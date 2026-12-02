<?php
declare(strict_types=1);

namespace App\Http\Controllers;

use App\Assignments\AssignmentContract as C;
use App\Assignments\AssignmentSchedule as S;
use App\Assignments\AssignmentRetention as R;
use App\Assignments\MonthlyCreationQuota;
use App\Identity\Protocol as P;
use App\Events\DatabaseEventInboxLedger;
use App\Events\EventAdmission;
use App\Events\EventConsumer;
use Illuminate\Support\Str;
use App\Photo\PhotoSync;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * P1-04 narrow server vertical: encrypted assignment, signed invitation,
 * signed consent and photo/recipient-grant binding. No direct S3 access.
 */
final class AssignmentV1Controller extends Controller
{
    public function __construct(
        private readonly PhotoSync $sync,
        private readonly MonthlyCreationQuota $quota,
    ) {}

    private function signed(Request $r,object $account,string $domain,array $keys): array
    {
        $data=P::exact($r->json()->all(),['contract','signature']);
        abort_unless(is_string($data['contract'])&&is_string($data['signature']),422);
        return C::signed($data['contract'],$data['signature'],
          $account->account_spki,$domain,$keys);
    }

    private function assignment(string $id):object
    {
        P::uuid($id);
        $a=DB::table('assignment_records_v1')->where('id',$id)->first();
        abort_unless($a,404);
        R::requireAvailable($a);
        return $a;
    }

    /** Authenticated and current, never based on a browser-supplied month. */
    public function capabilities(Request $r)
    {
        $this->sync->actor($r);
        return $this->sync->json(['ownerPhotoReplacement'=>\App\Assignments\AssignmentOwnedReplacement::enabled(),
            'ownerRetentionDeletion'=>\App\Assignments\AssignmentOwnedRetentionDeletion::enabled()]);
    }

    public function usage(Request $r)
    {
        [$actor]=$this->sync->actor($r);
        return $this->sync->json($this->quota->usage($actor->id));
    }

    public function create(Request $r)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $c=$this->signed($r,$actor,'pb3.assignment.v1',[
            'version','assignmentId','operationId','ownerAccountId',
            'revision','policyRevision','state','startsAt','endsAt',
            'photoGoal','allowedMedia','privateEnvelope',
        ]);
        C::creation($c,$actor->id);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($c,$actor,$hash,$r){
            // Serialize concurrent creation from the same owner.
            DB::table('identity_accounts')->where('id',$actor->id)->lockForUpdate()->first();
            $existing=DB::table('assignment_records_v1')
              ->where('id',$c['assignmentId'])->first();
            if($existing){
                abort_unless($existing->owner_account_id===$actor->id
                  &&hash_equals($existing->contract_hash,$hash),409);
                return $this->sync->json(['assignmentId'=>$existing->id,
                  'state'=>$existing->state,'revision'=>(int)$existing->revision,
                  'unchanged'=>true]);
            }
            abort_if(DB::table('assignment_records_v1')
              ->where('operation_id',$c['operationId'])->exists(),409);
            // Historical signed IDs and operations remain spent even if
            // an old assignment row was physically deleted. Never revive
            // a logically gone assignment or refund its monthly usage.
            abort_if(DB::table('assignment_creation_meter_v1')
              ->where('assignment_id',$c['assignmentId'])
              ->orWhere('operation_id',$c['operationId'])->exists(),410);
            // A signed create replay above must still ACK after monthly quota
            // exhaustion. A genuinely NEW create is gated under the SAME
            // account row lock used by all concurrent create transactions.
            // The user's signed startsAt is never used to choose the month.
            $createdAt=\Carbon\CarbonImmutable::now('UTC');
            $usage=$this->quota->usage($actor->id,$createdAt);
            if($usage['remaining']===0){
                return $this->sync->json([
                    'error'=>'assignment.monthly_quota_exceeded',
                    'limit'=>$usage['limit'],
                    'periodEnd'=>$usage['periodEnd'],
                ],403);
            }
            DB::table('assignment_records_v1')->insert([
                'id'=>$c['assignmentId'],'owner_account_id'=>$actor->id,
                'operation_id'=>$c['operationId'],'contract_hash'=>$hash,
                'contract_json'=>$r->json('contract'),'owner_signature'=>$r->json('signature'),
                'private_envelope_json'=>C::envelope($c['privateEnvelope']),
                'state'=>'active','revision'=>1,'policy_revision'=>1,
                'photo_goal'=>$c['photoGoal'],'starts_at'=>$c['startsAt'],
                'ends_at'=>$c['endsAt'],'created_at'=>$createdAt,
                'updated_at'=>$createdAt,
            ]);
            // Append in the SAME account-locked transaction. It survives
            // later assignment deletion and cannot be submitted by clients.
            DB::table('assignment_creation_meter_v1')->insert([
                'assignment_id'=>$c['assignmentId'],
                'owner_account_id'=>$actor->id,
                'operation_id'=>$c['operationId'],
                'created_at'=>$createdAt,
            ]);
            return $this->sync->json(['assignmentId'=>$c['assignmentId'],
              'state'=>'active','revision'=>1,'unchanged'=>false],201);
        },3);
    }

    /**
     * Owner-signed, append-only policy revisions. The immutable signed creation
     * policy is the trust root; previous revision bindings remain verifiable.
     */
    public function changePolicy(Request $r,string $assignmentId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $raw=$r->json('contract');
        $shape=is_string($raw)?json_decode($raw,true,32):null;
        $policyVersion=is_array($shape)?($shape['version']??null):null;
        $withRequirements=in_array($policyVersion,[2,3,4,5,6,7,8,9,10,11,12],true);
        $keys=[
            'version','operationId','assignmentId','ownerAccountId',
            'rootPolicyHash','previousPolicyHash',
            'fromPolicyRevision','toPolicyRevision','photoGoal','allowedMedia',
        ];
        if($withRequirements)$keys=array_merge($keys,[
            'requiredCategory','descriptionMinLength','requiredGps',
        ]);
        if(in_array($policyVersion,[4,5,6,7,8,9,10,11,12],true))$keys=array_merge($keys,['videoGoal','audioGoal']);
        if(in_array($policyVersion,[5,6,7,8,9,10,11,12],true))$keys=array_merge($keys,['videoRequirements','audioRequirements']);
        if(in_array($policyVersion,[6,7,8,9,10,11,12],true))$keys=array_merge($keys,['photoAdvanced','videoAdvanced','audioAdvanced']);
        if(in_array($policyVersion,[7,8,9,10,11,12],true))$keys[]='allowImport';
        if(in_array($policyVersion,[8,9,10,11,12],true))$keys[]='numberFiles';
        if(in_array($policyVersion,[9,10,11,12],true))$keys[]='allowEdit';
        if(in_array($policyVersion,[10,11,12],true))$keys[]='replaceOriginal';
        if(in_array($policyVersion,[11,12],true))$keys[]='viewMode';
        if($policyVersion===12)$keys[]='allowShare';
        $domain=match($policyVersion){
            12=>'pb3.assignment-policy.v12',
            11=>'pb3.assignment-policy.v11',
            10=>'pb3.assignment-policy.v10',
            9=>'pb3.assignment-policy.v9',
            8=>'pb3.assignment-policy.v8',
            7=>'pb3.assignment-policy.v7',
            6=>'pb3.assignment-policy.v6',
            5=>'pb3.assignment-policy.v5',
            4=>'pb3.assignment-policy.v4',
            3=>'pb3.assignment-policy.v3',
            2=>'pb3.assignment-policy.v2',
            default=>'pb3.assignment-policy.v1',
        };
        $c=$this->signed($r,$actor,$domain,$keys);
        C::policyAmendment($c,$actor->id,$assignmentId);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($c,$actor,$assignmentId,$r,$hash){
            $a=DB::table('assignment_records_v1')
                ->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a&&$a->owner_account_id===$actor->id,404);
            $root=hash('sha256',$a->contract_json);
            abort_unless(hash_equals($root,$c['rootPolicyHash']),409);
            $existing=DB::table('assignment_policy_events_v1')
                ->where('operation_id',$c['operationId'])->first();
            if($existing){
                abort_unless($existing->assignment_id===$a->id
                    &&hash_equals($existing->contract_hash,$hash),409);
                return $this->sync->json([
                    'assignmentId'=>$a->id,
                    'policyRevision'=>(int)$a->policy_revision,
                    'photoGoal'=>$a->photo_goal===null?null:(int)$a->photo_goal,
                    'unchanged'=>true,
                ]);
            }
            abort_unless($a->state==='active'
                &&R::filesOpen($a)
                &&(!S::current($a)['blockAfterEnd']
                    ||S::current($a)['endsAt']>PhotoSync::nowMs())
                &&(int)$a->policy_revision===$c['fromPolicyRevision']
                &&$c['toPolicyRevision']===(int)$a->policy_revision+1,409);
            $previousValues=$a->latest_policy_contract!==null
                ?json_decode($a->latest_policy_contract,true,32,JSON_THROW_ON_ERROR)
                :[];
            $oldVersion=(int)($previousValues['version']??1);
            // No signed client is allowed to downgrade away existing capture
            // requirements or newly granted media capabilities.
            abort_unless($c['version']>=$oldVersion,409);
            $oldRules=$oldVersion>=2;
            $currentCategory=$oldRules?$previousValues['requiredCategory']:false;
            $currentMinLength=$oldRules?$previousValues['descriptionMinLength']:0;
            $currentGps=$oldRules?$previousValues['requiredGps']:false;
            $currentMedia=$oldVersion>=3?$previousValues['allowedMedia']:['photo'];
            $differentRules=$c['version']>=2
                &&($c['requiredCategory']!==$currentCategory
                    ||$c['descriptionMinLength']!==$currentMinLength
                    ||$c['requiredGps']!==$currentGps);
            $differentMedia=$c['allowedMedia']!==$currentMedia;
            $currentVideoGoal=$oldVersion>=4?$previousValues['videoGoal']:null;
            $currentAudioGoal=$oldVersion>=4?$previousValues['audioGoal']:null;
            $differentGoals=$c['version']>=4
                &&($c['videoGoal']!==$currentVideoGoal
                    ||$c['audioGoal']!==$currentAudioGoal);
            $defaults=['requiredCategory'=>false,'descriptionMinLength'=>0,'requiredGps'=>false];
            $differentMediaRules=$c['version']>=5
                &&($c['videoRequirements']!==($oldVersion>=5?$previousValues['videoRequirements']:$defaults)
                    ||$c['audioRequirements']!==($oldVersion>=5?$previousValues['audioRequirements']:$defaults));
            $emptyAdvanced=['allowedCategories'=>[],'requiredTags'=>[]];
            $differentAdvanced=$c['version']>=6 && (
                $c['photoAdvanced']!==($oldVersion>=6?$previousValues['photoAdvanced']:$emptyAdvanced)
                ||$c['videoAdvanced']!==($oldVersion>=6?$previousValues['videoAdvanced']:$emptyAdvanced)
                ||$c['audioAdvanced']!==($oldVersion>=6?$previousValues['audioAdvanced']:$emptyAdvanced));
            $differentImport=$c['version']>=7&&$c['allowImport']!==($previousValues['allowImport']??true);
            $differentNumbering=$c['version']>=8&&$c['numberFiles']!==($previousValues['numberFiles']??false);
            $differentEdit=$c['version']>=9&&$c['allowEdit']!==($previousValues['allowEdit']??true);
            $differentReplacement=$c['version']>=10&&$c['replaceOriginal']!==($previousValues['replaceOriginal']??false);
            if($differentReplacement&&$c['replaceOriginal'])
                abort_unless(\App\Assignments\AssignmentOwnedReplacement::enabled(),409,'assignment.replacement_disabled');
            $differentView=$c['version']>=11&&$c['viewMode']!==($previousValues['viewMode']??'full');
            $differentShare=$c['version']===12&&$c['allowShare']!==($previousValues['allowShare']??true);
            abort_unless($differentShare||$differentView||$differentReplacement||$differentEdit||$differentNumbering||$differentImport||$differentRules||$differentMedia||$differentGoals||$differentMediaRules||$differentAdvanced
                ||($a->photo_goal===null?null:(int)$a->photo_goal)!==$c['photoGoal'],409);
            $previous=hash('sha256',$a->latest_policy_contract??$a->contract_json);
            abort_unless(hash_equals($previous,$c['previousPolicyHash']),409);
            $at=PhotoSync::nowMs();
            DB::table('assignment_policy_events_v1')->insert([
                'operation_id'=>$c['operationId'],'assignment_id'=>$a->id,
                'from_revision'=>$c['fromPolicyRevision'],
                'to_revision'=>$c['toPolicyRevision'],
                'contract_hash'=>$hash,'contract_json'=>$r->json('contract'),
                'owner_signature'=>$r->json('signature'),
                'occurred_at_ms'=>$at,
                'created_at'=>\Carbon\CarbonImmutable::createFromTimestampMs($at,'UTC'),
            ]);
            DB::table('assignment_records_v1')->where('id',$a->id)->update([
                'policy_revision'=>$c['toPolicyRevision'],
                'photo_goal'=>$c['photoGoal'],
                'latest_policy_contract'=>$r->json('contract'),
                'latest_policy_signature'=>$r->json('signature'),
                'updated_at'=>now(),
            ]);
            return $this->sync->json([
                'assignmentId'=>$a->id,
                'policyRevision'=>$c['toPolicyRevision'],
                'photoGoal'=>$c['photoGoal'],'unchanged'=>false,
            ]);
        },3);
    }

    /**
     * P1-19: signed append-only AEAD ciphertext. Never rewrite the signed
     * creation envelope, reuse an AES-GCM nonce, or rotate the shared DEK:
     * otherwise existing accepted invitees lose access.
     */
    public function changePrivateText(Request $r,string $assignmentId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $c=$this->signed($r,$actor,'pb3.assignment-private.v2',[
            'version','operationId','assignmentId','ownerAccountId',
            'rootPrivateHash','previousPrivateHash',
            'fromPrivateRevision','toPrivateRevision','privateEnvelope',
        ]);
        C::privateTextAmendment($c,$actor->id,$assignmentId);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($c,$actor,$assignmentId,$r,$hash){
            $a=DB::table('assignment_records_v1')->where('id',$assignmentId)
                ->lockForUpdate()->first();
            abort_unless($a&&$a->owner_account_id===$actor->id,404);
            abort_unless(hash_equals(hash('sha256',$a->private_envelope_json),
                $c['rootPrivateHash']),409);
            // Idempotent lost-ACK after a later revision or a finished state.
            $existing=DB::table('assignment_private_events_v1')
                ->where('operation_id',$c['operationId'])->first();
            if($existing){
                abort_unless($existing->assignment_id===$a->id
                    &&hash_equals($existing->contract_hash,$hash),409);
                return $this->sync->json([
                    'assignmentId'=>$a->id,
                    'privateRevision'=>(int)$a->private_revision,
                    'unchanged'=>true,
                ]);
            }
            abort_unless($a->state==='active'
                &&R::assignmentOpen($a)
                &&(!S::current($a)['blockAfterEnd']
                    ||S::current($a)['endsAt']>PhotoSync::nowMs())
                &&(int)$a->private_revision===$c['fromPrivateRevision'],409);
            $previous=$a->latest_private_contract??$a->private_envelope_json;
            abort_unless(hash_equals(hash('sha256',$previous),
                $c['previousPrivateHash']),409);
            $root=json_decode($a->private_envelope_json,true,16,JSON_THROW_ON_ERROR);
            $amendment=$c['privateEnvelope'];
            abort_unless($amendment['wrappedKey']===$root['wrappedKey'],409);
            // AES-GCM must never reuse a nonce with this unchanged DEK.
            abort_unless($amendment['iv']!==$root['iv'],409);
            abort_unless(!DB::table('assignment_private_events_v1')
                ->where('assignment_id',$a->id)
                ->where('cipher_iv',$amendment['iv'])->exists(),409);
            $when=PhotoSync::nowMs();
            DB::table('assignment_private_events_v1')->insert([
                'operation_id'=>$c['operationId'],'assignment_id'=>$a->id,
                'from_revision'=>$c['fromPrivateRevision'],
                'to_revision'=>$c['toPrivateRevision'],
                'contract_hash'=>$hash,'contract_json'=>$r->json('contract'),
                'owner_signature'=>$r->json('signature'),
                'cipher_iv'=>$amendment['iv'],'occurred_at_ms'=>$when,
                'created_at'=>\Carbon\CarbonImmutable::createFromTimestampMs($when,'UTC'),
            ]);
            DB::table('assignment_records_v1')->where('id',$a->id)->update([
                'private_revision'=>$c['toPrivateRevision'],
                'latest_private_contract'=>$r->json('contract'),
                'latest_private_signature'=>$r->json('signature'),
                'updated_at'=>now(),
            ]);
            return $this->sync->json([
                'assignmentId'=>$a->id,
                'privateRevision'=>$c['toPrivateRevision'],
                'unchanged'=>false,
            ]);
        },3);
    }

    /**
     * Owner or accepted member only. Returns signed AEAD event history, never
     * plaintext, keys, unaccepted invitees, filename, media or location.
     */
    public function privateTextHistory(Request $r,string $assignmentId)
    {
        [$actor]=$this->sync->actor($r);
        $a=$this->assignment($assignmentId);
        if($a->owner_account_id!==$actor->id){
            abort_unless(DB::table('assignment_invites_v1')
                ->where('assignment_id',$assignmentId)
                ->where('recipient_account_id',$actor->id)
                ->where('state','accepted')
                ->whereNotExists(static function($rev){
                    $rev->selectRaw('1')->from('assignment_member_removals_v1 as rm')
                        ->whereColumn('rm.invite_id','assignment_invites_v1.id');
                })->exists(),404);
        }
        $events=DB::table('assignment_private_events_v1')
            ->where('assignment_id',$assignmentId)
            ->orderBy('to_revision')->limit(1001)
            ->get(['from_revision','to_revision','contract_hash',
                'contract_json','owner_signature','occurred_at_ms']);
        abort_unless($events->count()===(int)$a->private_revision-1,409);
        return $this->sync->json([
            'assignmentId'=>$assignmentId,
            'privateRevision'=>(int)$a->private_revision,
            'rootPrivateHash'=>hash('sha256',$a->private_envelope_json),
            'events'=>$events->map(fn($e)=>[
                'fromPrivateRevision'=>(int)$e->from_revision,
                'toPrivateRevision'=>(int)$e->to_revision,
                'contractHash'=>$e->contract_hash,
                'contract'=>$e->contract_json,
                'signature'=>$e->owner_signature,
                'occurredAtMs'=>(int)$e->occurred_at_ms,
            ])->values()->all(),
        ]);
    }

    /**
     * P1-21 owner-signed association/assignment access deadlines.
     * This is NOT physical deletion of contributor-owned media: the uploader
     * retains ownership and independent TTL, other grants and S3 locations.
     */
    public function changeRetention(Request $r,string $assignmentId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $shape=json_decode((string)$r->json('contract'),true);
        $version=($shape['version']??null)===2?2:1;
        $c=$this->signed($r,$actor,'pb3.assignment-retention.v'.$version,[
            'version','operationId','assignmentId','ownerAccountId',
            'rootPolicyHash','previousRetentionHash',
            'fromRetentionRevision','toRetentionRevision',
            'filesAccessUntil','assignmentAccessUntil','deleteOriginals',
        ]);
        R::validate($c,$actor->id,$assignmentId);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($r,$actor,$c,$assignmentId,$hash){
            $a=DB::table('assignment_records_v1')
                ->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a&&$a->owner_account_id===$actor->id,404);
            abort_unless(hash_equals(hash('sha256',$a->contract_json),
                $c['rootPolicyHash']),409);
            $previousEvent=DB::table('assignment_retention_events_v1')
                ->where('operation_id',$c['operationId'])->first();
            if($previousEvent){
                abort_unless($previousEvent->assignment_id===$a->id
                    &&hash_equals($previousEvent->contract_hash,$hash),409);
                return $this->sync->json([
                    'assignmentId'=>$a->id,
                    'retentionRevision'=>(int)$a->retention_revision,
                    'unchanged'=>true,
                ]);
            }
            // Deadlines are immutable once reached: never resurrect an
            // assignment association or expose previously hidden receipts.
            abort_unless($a->state==='active'
                &&R::mayRevise($a)
                &&(int)$a->retention_revision===$c['fromRetentionRevision'],409);
            $previous=$a->latest_retention_contract??$a->contract_json;
            abort_unless(hash_equals(hash('sha256',$previous),
                $c['previousRetentionHash']),409);
            $old=R::current($a);
            $next=[
                'filesAccessUntil'=>$c['filesAccessUntil'],
                'assignmentAccessUntil'=>$c['assignmentAccessUntil'],
                'deleteOriginals'=>$c['deleteOriginals'],
            ];
            abort_unless($old!==$next,409);
            abort_if($next['deleteOriginals']&&!\App\Assignments\AssignmentOwnedRetentionDeletion::enabled(),409,'assignment.retention_deletion_disabled');
            R::validateDeadlinesAgainstSchedule($next,S::current($a));
            $at=PhotoSync::nowMs();
            foreach(['filesAccessUntil','assignmentAccessUntil'] as $key){
                abort_unless($next[$key]===null||$next[$key]>$at,409);
            }
            DB::table('assignment_retention_events_v1')->insert([
                'operation_id'=>$c['operationId'],
                'assignment_id'=>$a->id,
                'from_revision'=>$c['fromRetentionRevision'],
                'to_revision'=>$c['toRetentionRevision'],
                'contract_hash'=>$hash,
                'contract_json'=>$r->json('contract'),
                'owner_signature'=>$r->json('signature'),
                'occurred_at_ms'=>$at,
                'created_at'=>\Carbon\CarbonImmutable::createFromTimestampMs($at,'UTC'),
            ]);
            DB::table('assignment_records_v1')->where('id',$a->id)->update([
                'retention_revision'=>$c['toRetentionRevision'],
                'files_access_until'=>$c['filesAccessUntil'],
                'assignment_access_until'=>$c['assignmentAccessUntil'],
                'latest_retention_contract'=>$r->json('contract'),
                'latest_retention_signature'=>$r->json('signature'),
                'updated_at'=>now(),
            ]);
            return $this->sync->json([
                'assignmentId'=>$a->id,
                'retentionRevision'=>$c['toRetentionRevision'],
                'unchanged'=>false,
            ]);
        },3);
    }

    /** Public deadlines and signatures only: no file IDs, private text or DEKs. */
    public function retentionHistory(Request $r,string $assignmentId)
    {
        [$actor]=$this->sync->actor($r);
        P::uuid($assignmentId);
        $a=DB::table('assignment_records_v1')->where('id',$assignmentId)->first();
        abort_unless($a,404);
        if($a->owner_account_id!==$actor->id){
            R::requireAvailable($a);
            abort_unless(DB::table('assignment_invites_v1')
                ->where('assignment_id',$assignmentId)
                ->where('recipient_account_id',$actor->id)
                ->where('state','accepted')
                ->whereNotExists(static function($rev){
                    $rev->selectRaw('1')->from('assignment_member_removals_v1 as rm')
                        ->whereColumn('rm.invite_id','assignment_invites_v1.id');
                })->exists(),404);
        }
        $events=DB::table('assignment_retention_events_v1')
            ->where('assignment_id',$assignmentId)->orderBy('to_revision')
            ->limit(1001)->get(['from_revision','to_revision','contract_hash',
                'contract_json','owner_signature','occurred_at_ms']);
        abort_unless($events->count()===(int)$a->retention_revision-1,409);
        return $this->sync->json([
            'assignmentId'=>$assignmentId,
            'retentionRevision'=>(int)$a->retention_revision,
            'rootPolicyHash'=>hash('sha256',$a->contract_json),
            'events'=>$events->map(fn($e)=>[
                'fromRetentionRevision'=>(int)$e->from_revision,
                'toRetentionRevision'=>(int)$e->to_revision,
                'contractHash'=>$e->contract_hash,
                'contract'=>$e->contract_json,
                'signature'=>$e->owner_signature,
                'occurredAtMs'=>(int)$e->occurred_at_ms,
            ])->values()->all(),
        ]);
    }

    /**
     * Read-only owner maintenance receipt. A tombstone means DB cutoff was
     * recorded, NEVER that S3 ciphertext was physically removed.
     */
    public function retentionStatus(Request $r,string $assignmentId)
    {
        [$actor]=$this->sync->actor($r);
        P::uuid($assignmentId);
        $a=DB::table('assignment_records_v1')
            ->where('id',$assignmentId)
            ->where('owner_account_id',$actor->id)->first();
        abort_unless($a,404);
        $t=DB::table('assignment_retention_tombstones_v1')
            ->where('assignment_id',$assignmentId)->first();
        $counts=DB::table('assignment_owner_delete_events_v1')->where('assignment_id',$assignmentId)
            ->where('owner_account_id',$actor->id)->groupBy('result')->selectRaw('result,count(*) as n')->pluck('n','result');
        return $this->sync->json([
            'assignmentId'=>$assignmentId,
            'ownerDeletion'=>['marked'=>(int)($counts['marked']??0),'preservedDependencies'=>(int)($counts['preserved_dependencies']??0)],
            'filesAccessExpired'=>!R::filesOpen($a),
            'assignmentAccessExpired'=>!R::assignmentOpen($a),
            'filesCutoffRecorded'=>$t!==null&&$t->files_marked_at!==null,
            'assignmentCutoffRecorded'=>$t!==null&&$t->assignment_marked_at!==null,
            'physicalDeletionConfirmed'=>false,
            'physicalStatus'=>($counts['marked']??0)>0?'pending_gc_verification':'not_authorized',
        ]);
    }

    /**
     * Owner-signed, independently versioned schedule changes. Root creation
     * timestamps are immutable and always remain verifiable by recipients.
     * A schedule edit never expires or deletes stored media.
     */
    public function changeSchedule(Request $r,string $assignmentId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $c=$this->signed($r,$actor,'pb3.assignment-schedule.v1',[
            'version','operationId','assignmentId','ownerAccountId',
            'rootPolicyHash','previousScheduleHash',
            'fromScheduleRevision','toScheduleRevision',
            'startsAt','endsAt','blockBeforeStart','blockAfterEnd',
        ]);
        S::validate($c,$actor->id,$assignmentId);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($r,$actor,$c,$assignmentId,$hash){
            $a=DB::table('assignment_records_v1')->where('id',$assignmentId)
                ->lockForUpdate()->first();
            abort_unless($a&&$a->owner_account_id===$actor->id,404);
            abort_unless(hash_equals(hash('sha256',$a->contract_json),
                $c['rootPolicyHash']),409);
            // Lost-ACK replay is idempotent even if the assignment was
            // subsequently finished, rescheduled, or another device changed it.
            $existing=DB::table('assignment_schedule_events_v1')
                ->where('operation_id',$c['operationId'])->first();
            if($existing){
                abort_unless($existing->assignment_id===$a->id
                    &&hash_equals($existing->contract_hash,$hash),409);
                return $this->sync->json([
                    'assignmentId'=>$a->id,
                    'scheduleRevision'=>(int)$a->schedule_revision,
                    'unchanged'=>true,
                ]);
            }
            abort_unless($a->state==='active'
                &&R::mayRevise($a)
                &&(int)$a->schedule_revision===$c['fromScheduleRevision'],409);
            $previous=$a->latest_schedule_contract??$a->contract_json;
            abort_unless(hash_equals(hash('sha256',$previous),
                $c['previousScheduleHash']),409);
            $old=S::current($a);
            R::validateDeadlinesAgainstSchedule(R::current($a),[
                'endsAt'=>$c['endsAt'],
            ]);
            abort_unless($old!==[
                'startsAt'=>$c['startsAt'],'endsAt'=>$c['endsAt'],
                'blockBeforeStart'=>$c['blockBeforeStart'],
                'blockAfterEnd'=>$c['blockAfterEnd'],
            ],409);
            $now=PhotoSync::nowMs();
            DB::table('assignment_schedule_events_v1')->insert([
                'operation_id'=>$c['operationId'],
                'assignment_id'=>$a->id,
                'from_revision'=>$c['fromScheduleRevision'],
                'to_revision'=>$c['toScheduleRevision'],
                'contract_hash'=>$hash,'contract_json'=>$r->json('contract'),
                'owner_signature'=>$r->json('signature'),
                'occurred_at_ms'=>$now,
                'created_at'=>\Carbon\CarbonImmutable::createFromTimestampMs($now,'UTC'),
            ]);
            DB::table('assignment_records_v1')->where('id',$a->id)->update([
                'schedule_revision'=>$c['toScheduleRevision'],
                'latest_schedule_contract'=>$r->json('contract'),
                'latest_schedule_signature'=>$r->json('signature'),
                'updated_at'=>now(),
            ]);
            return $this->sync->json([
                'assignmentId'=>$a->id,
                'scheduleRevision'=>$c['toScheduleRevision'],
                'unchanged'=>false,
            ]);
        },3);
    }

    /** Owner or previously accepted contributor; unsigned viewers get 404. */
    public function scheduleHistory(Request $r,string $assignmentId)
    {
        [$actor]=$this->sync->actor($r);
        $a=$this->assignment($assignmentId);
        if($a->owner_account_id!==$actor->id){
            abort_unless(DB::table('assignment_invites_v1')
                ->where('assignment_id',$assignmentId)
                ->where('recipient_account_id',$actor->id)
                ->where('state','accepted')
                ->whereNotExists(static function($rev){
                    $rev->selectRaw('1')->from('assignment_member_removals_v1 as rm')
                        ->whereColumn('rm.invite_id','assignment_invites_v1.id');
                })->exists(),404);
        }
        $events=DB::table('assignment_schedule_events_v1')
            ->where('assignment_id',$assignmentId)
            ->orderBy('to_revision')->limit(1001)
            ->get(['from_revision','to_revision','contract_hash',
                'contract_json','owner_signature','occurred_at_ms']);
        abort_unless($events->count()===(int)$a->schedule_revision-1,409);
        return $this->sync->json([
            'assignmentId'=>$assignmentId,
            'scheduleRevision'=>(int)$a->schedule_revision,
            'rootPolicyHash'=>hash('sha256',$a->contract_json),
            'events'=>$events->map(fn($e)=>[
                'fromScheduleRevision'=>(int)$e->from_revision,
                'toScheduleRevision'=>(int)$e->to_revision,
                'contractHash'=>$e->contract_hash,
                'contract'=>$e->contract_json,
                'signature'=>$e->owner_signature,
                'occurredAtMs'=>(int)$e->occurred_at_ms,
            ])->values()->all(),
        ]);
    }

    /**
     * A finish/resume command changes server permissions without changing the
     * immutable owner-signed capture policy or deleting participants' media.
     * Every transition has a signed, revision-locked, append-only operation.
     */
    public function changeState(Request $r,string $assignmentId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $c=$this->signed($r,$actor,'pb3.assignment-state.v1',[
            'version','operationId','assignmentId','ownerAccountId',
            'policyHash','policyRevision','fromRevision','toRevision',
            'action','state',
        ]);
        C::stateChange($c,$actor->id,$assignmentId);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($actor,$assignmentId,$c,$hash,$r){
            $a=DB::table('assignment_records_v1')
                ->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a&&$a->owner_account_id===$actor->id,404);
            abort_unless(hash_equals(hash('sha256',$a->contract_json),
                $c['policyHash']),409);
            $existing=DB::table('assignment_state_events_v1')
                ->where('operation_id',$c['operationId'])->first();
            if($existing){
                abort_unless($existing->assignment_id===$a->id
                    &&hash_equals($existing->contract_hash,$hash),409);
                return $this->sync->json([
                    'assignmentId'=>$a->id,'state'=>$a->state,
                    'revision'=>(int)$a->revision,'unchanged'=>true,
                ]);
            }
            abort_unless(R::assignmentOpen($a)
                &&(int)$a->revision===$c['fromRevision']
                &&$c['toRevision']===(int)$a->revision+1
                &&$c['policyRevision']===1,409);
            $expected=$c['action']==='finish'?'active':'finished';
            abort_unless($a->state===$expected,409);
            // A finished assignment cannot resume beyond its configured end.
            if($c['action']==='resume'){
                $schedule=S::current($a);
                abort_if($schedule['blockAfterEnd']
                    &&$schedule['endsAt']!==null
                    &&$schedule['endsAt']<=PhotoSync::nowMs(),409);
            }
            // The DB connection formats DateTime bindings to second precision.
            // Store the authoritative receipt instant as an integer as well,
            // derived from the same server clock/UTC instant as created_at.
            $occurredAtMs=PhotoSync::nowMs();
            DB::table('assignment_state_events_v1')->insert([
                'operation_id'=>$c['operationId'],'assignment_id'=>$a->id,
                'from_revision'=>$c['fromRevision'],
                'to_revision'=>$c['toRevision'],
                'state'=>$c['state'],'contract_hash'=>$hash,
                'contract_json'=>$r->json('contract'),
                'owner_signature'=>$r->json('signature'),
                'occurred_at_ms'=>$occurredAtMs,
                'created_at'=>\Carbon\CarbonImmutable::createFromTimestampMs(
                    $occurredAtMs,'UTC'),
            ]);
            DB::table('assignment_records_v1')->where('id',$a->id)->update([
                'state'=>$c['state'],'revision'=>$c['toRevision'],
                'latest_state_contract'=>$r->json('contract'),
                'latest_state_signature'=>$r->json('signature'),
                'updated_at'=>now(),
            ]);
            return $this->sync->json([
                'assignmentId'=>$a->id,'state'=>$c['state'],
                'revision'=>$c['toRevision'],'unchanged'=>false,
            ]);
        },3);
    }

    public function index(Request $r)
    {
        return $this->assignmentListings($r);
    }

    public function editor(Request $r,string $assignmentId)
    {
        return $this->assignmentListings($r,$assignmentId);
    }

    private function assignmentListings(Request $r,?string $assignmentId=null)
    {
        [$actor]=$this->sync->actor($r);
        $after=$r->query('after');
        if($after!==null){abort_unless(is_string($after),422);P::uuid($after);}
        $now=PhotoSync::nowMs();
        $q=DB::table('assignment_records_v1 as a')
          ->join('identity_accounts as owner','owner.id','=','a.owner_account_id')
          ->where(function($q)use($now){
              $q->whereNull('a.assignment_access_until')
                ->orWhere('a.assignment_access_until','>',$now);
          })
          ->where(function($query)use($actor){
              $query->where('a.owner_account_id',$actor->id)
                ->orWhereExists(function($sub)use($actor){
                    $sub->selectRaw('1')->from('assignment_invites_v1 as i')
                      ->whereColumn('i.assignment_id','a.id')
                      ->where('i.recipient_account_id',$actor->id)
                      ->where('i.state','accepted')
                        ->whereNotExists(static function($rev){
                            $rev->selectRaw('1')
                                ->from('assignment_member_removals_v1 as rm')
                                ->whereColumn('rm.invite_id','i.id');
                        });
                });
          });
        if($after!==null)$q->where('a.id','>',$after);
        if($assignmentId!==null){
            $q->where('a.id',$assignmentId)->where('a.owner_account_id',$actor->id);
        }
        $columns=[
            'a.id','a.owner_account_id','a.state','a.revision',
            'a.policy_revision','a.photo_goal','a.starts_at','a.ends_at',
            'a.private_envelope_json','a.contract_json','a.owner_signature',
            'a.latest_state_contract','a.latest_state_signature',
            'a.latest_policy_contract','a.latest_policy_signature',
            'a.private_revision','a.latest_private_contract','a.latest_private_signature',
            'a.schedule_revision','a.latest_schedule_contract','a.latest_schedule_signature',
            'a.retention_revision','a.latest_retention_contract','a.latest_retention_signature',
            'a.files_access_until','a.assignment_access_until',
            'owner.account_spki as owner_account_spki',
        ];
        $now=PhotoSync::nowMs();
        // An authoritative receipt must still have an active, contributor-
        // owned photo and explicit E2EE grant to this assignment's owner.
        // Counting the submissions endpoint's first 50 rows is WRONG:
        // assignment targets can be 1..9999 with no upload limit from goals.
        $sqlite=DB::connection()->getDriverName()==='sqlite';
        $rows=$q->select($columns)->selectSub(function($sub)use($now,$sqlite){
            // Owner captures already carry validated assignment binding in
            // their signed Photo contract and need no grant back to the owner.
            $sub->from('photo_records as own_photo')
                ->whereColumn('own_photo.account_id','a.owner_account_id')
                ->where('own_photo.state','active')->where('own_photo.expires_at','>',$now)
                ->whereRaw($sqlite
                    ?"json_extract(own_photo.contract_json, '$.capture.assignmentId') = a.id"
                    :"own_photo.contract_json::jsonb #>> '{capture,assignmentId}' = a.id::text")
                ->whereRaw($sqlite
                    ?"json_extract(own_photo.contract_json, '$.capture.ownerAccountId') = a.owner_account_id"
                    :"own_photo.contract_json::jsonb #>> '{capture,ownerAccountId}' = a.owner_account_id::text")
                ->selectRaw('COUNT(*)');
        },'own_photo_count')->selectSub(function($sub)use($now){
            $sub->from('assignment_submissions_v1 as s')
                ->join('photo_records as p','p.id','=','s.photo_id')
                ->join('photo_access_grants as g','g.id','=','s.photo_grant_id')
                ->whereColumn('s.assignment_id','a.id')
                ->whereColumn('p.account_id','s.contributor_account_id')
                ->whereColumn('g.photo_id','s.photo_id')
                ->whereColumn('g.owner_account_id','s.contributor_account_id')
                ->whereColumn('g.recipient_account_id','a.owner_account_id')
                ->whereExists(function($member){
                    $member->selectRaw('1')
                        ->from('assignment_invites_v1 as i')
                        ->whereColumn('i.assignment_id','s.assignment_id')
                        ->whereColumn('i.recipient_account_id','s.contributor_account_id')
                        ->whereColumn('i.owner_account_id','a.owner_account_id')
                        ->where('i.role','contributor')
                        ->where('i.state','accepted')
                        ->whereNotExists(static function($rev){
                            $rev->selectRaw('1')
                                ->from('assignment_member_removals_v1 as rm')
                                ->whereColumn('rm.invite_id','i.id');
                        });
                })
                ->where('p.state','active')->where('p.expires_at','>',$now)
                ->where('g.state','active')->where('g.expires_at','>',$now)
                ->selectRaw('COUNT(*)');
        },'confirmed_photo_count');
        // The legacy photo_records and modern encrypted P2 Photo MediaFile
        // submission stores are distinct. Count both LIVE, assignment-scoped
        // ciphertext grants, never queued optimistic client entries.
        $rows->selectSub(function($sub)use($now){
            $sub->from('assignment_media_submissions_v1 as s')
                ->join('media_files_v1 as m','m.id','=','s.media_id')
                ->join('media_recipient_grants_v1 as g','g.id','=','s.media_grant_id')
                ->whereColumn('s.assignment_id','a.id')
                ->where('s.media_type','photo')
                ->where('m.media_type','photo')
                ->whereColumn('m.account_id','s.contributor_account_id')
                ->whereColumn('m.contract_hash','s.media_contract_hash')
                ->whereColumn('g.media_id','s.media_id')
                ->whereColumn('g.owner_account_id','s.contributor_account_id')
                ->whereColumn('g.recipient_account_id','a.owner_account_id')
                ->whereColumn('g.assignment_id','s.assignment_id')
                ->whereExists(function($members){
                    $members->selectRaw('1')->from('assignment_invites_v1 as i')
                        ->whereColumn('i.assignment_id','s.assignment_id')
                        ->whereColumn('i.recipient_account_id',
                            's.contributor_account_id')
                        ->where('i.role','contributor')
                        ->where('i.state','accepted')
                        ->whereNotExists(static function($rev){
                            $rev->selectRaw('1')
                                ->from('assignment_member_removals_v1 as rm')
                                ->whereColumn('rm.invite_id','i.id');
                        });
                })
                ->where('m.state','active')->where('m.expires_at','>',$now)
                ->where('g.state','active')->where('g.expires_at','>',$now)
                ->selectRaw('COUNT(*)');
        },'confirmed_p2_photo_count');
        // Independent and full server-derived counts. Never infer progress
        // from the first 50 paginated receipts or a client-reported count.
        foreach(['video','audio'] as $kind){
            $rows->selectSub(function($sub)use($now,$kind){
                $sub->from('assignment_media_submissions_v1 as s')
                    ->join('media_files_v1 as m','m.id','=','s.media_id')
                    ->join('media_recipient_grants_v1 as g','g.id','=','s.media_grant_id')
                    ->whereColumn('s.assignment_id','a.id')
                    ->where('s.media_type',$kind)
                    ->whereColumn('m.account_id','s.contributor_account_id')
                    ->whereColumn('m.contract_hash','s.media_contract_hash')
                    ->whereColumn('g.media_id','s.media_id')
                    ->whereColumn('g.owner_account_id','s.contributor_account_id')
                    ->whereColumn('g.recipient_account_id','a.owner_account_id')
                    ->whereExists(static function($member){
                        $member->selectRaw('1')->from('assignment_invites_v1 as i')
                            ->whereColumn('i.assignment_id','s.assignment_id')
                            ->whereColumn('i.owner_account_id','a.owner_account_id')
                            ->whereColumn('i.recipient_account_id','s.contributor_account_id')
                            ->where('i.role','contributor')
                            ->where('i.state','accepted')
                            ->whereNotExists(static function($rev){
                                $rev->selectRaw('1')
                                    ->from('assignment_member_removals_v1 as rm')
                                    ->whereColumn('rm.invite_id','i.id');
                            });
                    })
                    ->where('m.state','active')->where('m.expires_at','>',$now)
                    ->where('g.state','active')->where('g.expires_at','>',$now)
                    ->selectRaw('COUNT(*)');
            },'confirmed_'.$kind.'_count');
        }
        foreach(['photo','video','audio'] as $kind){
            $rows->selectSub(function($sub)use($now,$kind){
                $sub->from('assignment_owned_media_v1 as own')
                    ->join('media_files_v1 as m','m.id','=','own.media_id')
                    ->whereColumn('own.assignment_id','a.id')
                    ->whereColumn('own.owner_account_id','a.owner_account_id')
                    ->whereColumn('m.account_id','own.owner_account_id')
                    ->whereColumn('m.contract_hash','own.media_contract_hash')
                    // Retained copies remain visible, but are not new capture evidence.
                    ->whereNull('own.edited_from_media_id')
                    ->where('own.media_type',$kind)->where('m.media_type',$kind)
                    ->where('m.state','active')->where('m.expires_at','>',$now)
                    ->whereNotExists(static function($archive){
                        $archive->selectRaw('1')->from('browser_archive_entries_v1 as ba')
                            ->whereColumn('ba.asset_id','m.id')->where('ba.kind','media')
                            ->whereIn('ba.state',['archived','deleting']);
                    })->selectRaw('COUNT(*)');
            },'own_p2_'.$kind.'_count');
        }
        $rows=$rows->orderBy('a.id')->limit($assignmentId===null?51:1)->get();
        if($assignmentId!==null)abort_if($rows->isEmpty(),404);
        $more=$rows->count()>50;
        $items=$rows->take(50)->map(fn($x)=>[
            'assignmentId'=>$x->id,'ownerAccountId'=>$x->owner_account_id,
            'state'=>$x->state,'revision'=>(int)$x->revision,
            'policyRevision'=>(int)$x->policy_revision,
            'photoGoal'=>$x->photo_goal===null?null:(int)$x->photo_goal,
            'videoGoal'=>(static function()use($x){
                $policy=$x->latest_policy_contract
                    ?json_decode($x->latest_policy_contract,true,32,JSON_THROW_ON_ERROR):null;
                return ($policy['version']??0)>=4?$policy['videoGoal']:null;
            })(),
            'audioGoal'=>(static function()use($x){
                $policy=$x->latest_policy_contract
                    ?json_decode($x->latest_policy_contract,true,32,JSON_THROW_ON_ERROR):null;
                return ($policy['version']??0)>=4?$policy['audioGoal']:null;
            })(),
            'confirmedPhotoCount'=>$x->files_access_until!==null
                &&(int)$x->files_access_until<=PhotoSync::nowMs()
                ?0:(int)$x->own_photo_count+(int)$x->confirmed_photo_count+(int)$x->confirmed_p2_photo_count+(int)$x->own_p2_photo_count,
            'confirmedVideoCount'=>$x->files_access_until!==null
                &&(int)$x->files_access_until<=PhotoSync::nowMs()
                ?0:(int)$x->confirmed_video_count+(int)$x->own_p2_video_count,
            'confirmedAudioCount'=>$x->files_access_until!==null
                &&(int)$x->files_access_until<=PhotoSync::nowMs()
                ?0:(int)$x->confirmed_audio_count+(int)$x->own_p2_audio_count,
            'startsAt'=>(int)$x->starts_at,
            'endsAt'=>$x->ends_at===null?null:(int)$x->ends_at,
            'privateEnvelope'=>json_decode($x->private_envelope_json,true,16,JSON_THROW_ON_ERROR),
            'privateRevision'=>(int)$x->private_revision,
            'privateAmendmentContract'=>$x->latest_private_contract,
            'privateAmendmentSignature'=>$x->latest_private_signature,
            'scheduleRevision'=>(int)$x->schedule_revision,
            'scheduleAmendmentContract'=>$x->latest_schedule_contract,
            'scheduleAmendmentSignature'=>$x->latest_schedule_signature,
            'retentionRevision'=>(int)$x->retention_revision,
            'retentionAmendmentContract'=>$x->latest_retention_contract,
            'retentionAmendmentSignature'=>$x->latest_retention_signature,
            'filesAccessUntil'=>$x->files_access_until===null?null:(int)$x->files_access_until,
            'assignmentAccessUntil'=>$x->assignment_access_until===null?null:(int)$x->assignment_access_until,
            // A client must verify this owner's original signed policy before
            // trusting capture constraints. Server metadata alone is not a signature.
            'policyContract'=>$x->contract_json,
            'policySignature'=>$x->owner_signature,
            'policyAmendmentContract'=>$x->latest_policy_contract,
            'policyAmendmentSignature'=>$x->latest_policy_signature,
            'stateContract'=>$x->latest_state_contract,
            'stateSignature'=>$x->latest_state_signature,
            'ownerAccountSpki'=>$x->owner_account_spki,
        ])->values()->all();
        return $this->sync->json(['items'=>$items,
            'nextCursor'=>$more&&$items?end($items)['assignmentId']:null]);
    }

    /**
     * Read-only owner-signed public revision history. The account must be the
     * owner or an accepted invitee, never merely a named recipient. No private
     * assignment fields, media bytes, keys or GPS are returned.
     */
    public function policyHistory(Request $r,string $assignmentId)
    {
        [$actor]=$this->sync->actor($r);
        $a=$this->assignment($assignmentId);
        if($a->owner_account_id!==$actor->id){
            abort_unless(DB::table('assignment_invites_v1')
                ->where('assignment_id',$assignmentId)
                ->where('recipient_account_id',$actor->id)
                ->where('state','accepted')
                ->whereNotExists(static function($rev){
                    $rev->selectRaw('1')->from('assignment_member_removals_v1 as rm')
                        ->whereColumn('rm.invite_id','assignment_invites_v1.id');
                })->exists(),404);
        }
        $events=DB::table('assignment_policy_events_v1')
            ->where('assignment_id',$assignmentId)
            ->orderBy('to_revision')->limit(1001)
            ->get(['from_revision','to_revision','contract_hash',
                'contract_json','owner_signature','occurred_at_ms']);
        abort_unless($events->count()===(int)$a->policy_revision-1,409);
        return $this->sync->json([
            'assignmentId'=>$assignmentId,
            'policyRevision'=>(int)$a->policy_revision,
            'rootPolicyHash'=>hash('sha256',$a->contract_json),
            'events'=>$events->map(fn($e)=>[
                'fromPolicyRevision'=>(int)$e->from_revision,
                'toPolicyRevision'=>(int)$e->to_revision,
                'contractHash'=>$e->contract_hash,
                'contract'=>$e->contract_json,
                'signature'=>$e->owner_signature,
                'occurredAtMs'=>(int)$e->occurred_at_ms,
            ])->values()->all(),
        ]);
    }

    public function invite(Request $r,string $assignmentId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $c=$this->signed($r,$actor,'pb3.assignment-invite.v1',[
            'version','inviteId','assignmentId','ownerAccountId',
            'recipientAccountId','recipientKeyDigest','role','expiresAt','envelope',
        ]);
        C::invite($c,$actor->id,$assignmentId);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($c,$actor,$assignmentId,$r,$hash){
            // Recipient account first: serialize their event stream before
            // taking assignment lock; no publication after commit.
            $recipientLock=DB::table('identity_accounts')
                ->where('id',$c['recipientAccountId'])->lockForUpdate()->first();
            abort_unless($recipientLock && $recipientLock->status==='ready',404);
            $a=DB::table('assignment_records_v1')
                ->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a&&$a->owner_account_id===$actor->id,404);
            // A lost ACK must remain replayable even after finish/expiry,
            // recipient rotation or a later change to the key directory.
            $other=DB::table('assignment_invites_v1')->where('id',$c['inviteId'])
                ->where('assignment_id',$assignmentId)
                ->where('recipient_account_id',$c['recipientAccountId'])->first();
            if($other){
                abort_unless(hash_equals($other->contract_hash,$hash),409);
                return $this->sync->json(['inviteId'=>$other->id,
                  'state'=>$other->state,'unchanged'=>true]);
            }
            abort_if(DB::table('assignment_invites_v1')->where('assignment_id',$assignmentId)
                ->where('recipient_account_id',$c['recipientAccountId'])->exists(),409);
            abort_unless($a->state==='active'&&R::filesOpen($a),409);
            $recipient=DB::table('identity_accounts')
              ->where('id',$c['recipientAccountId'])->where('status','ready')->first();
            abort_unless($recipient,404);
            $key=DB::table('account_exchange_keys')->where('account_id',$recipient->id)->first();
            abort_unless($key&&hash_equals($key->descriptor_hash,$c['recipientKeyDigest']),409);
            DB::table('assignment_invites_v1')->insert([
                'id'=>$c['inviteId'],'assignment_id'=>$assignmentId,
                'owner_account_id'=>$actor->id,
                'recipient_account_id'=>$recipient->id,'role'=>$c['role'],
                'recipient_key_digest'=>$c['recipientKeyDigest'],
                'state'=>'pending','contract_hash'=>$hash,
                'contract_json'=>$r->json('contract'),
                'owner_signature'=>$r->json('signature'),
                'expires_at'=>$c['expiresAt'],'created_at'=>now(),'updated_at'=>now(),
            ]);
            $notice=[
                'schemaVersion'=>1,
                'eventId'=>(string) Str::uuid(),
                'eventType'=>'AssignmentInvitationCreated',
                'accountId'=>(string)$recipient->id,
                'subjectType'=>'assignment_invite',
                'subjectId'=>$c['inviteId'],
                'occurredAtMs'=>PhotoSync::nowMs(),
                'revision'=>1,
            ];
            abort_unless((new EventConsumer(new DatabaseEventInboxLedger()))
                ->ingest($notice,(string)$recipient->id)===EventAdmission::Accepted,
                503,'assignment.invite_event_unavailable');
            return $this->sync->json(['inviteId'=>$c['inviteId'],
              'state'=>'pending','unchanged'=>false],201);
        },3);
    }

    /** Minimal current membership evidence for an explicit prospective grant.
     * Both parties must be eligible members; no arbitrary roster disclosure. */
    public function grantMembership(Request $r,string $assignmentId)
    {
        [$actor]=$this->sync->actor($r);
        $recipient=$r->query('recipientId');
        abort_unless(is_string($recipient)&&$recipient!==$actor->id,422);P::uuid($recipient);
        $a=$this->assignment($assignmentId);
        abort_unless($a->state==='active'&&R::filesOpen($a),409);
        if($actor->id!==$a->owner_account_id){
            abort_unless(\App\Assignments\AssignmentGrantScope::requireViewingMember($a->id,$a->owner_account_id,$actor->id)==='contributor',403);
            if($recipient!==$a->owner_account_id)
                abort_unless(\App\Assignments\AssignmentGrantScope::requireViewingMember($a->id,$a->owner_account_id,$recipient)==='curator',403);
        }
        $proof=\App\Assignments\AssignmentGrantScope::grantMemberships($a,$actor->id,$recipient);
        return $this->sync->json(['ownerAccountId'=>$a->owner_account_id,'items'=>$proof['items']]);
    }

    /** New consent epoch: retain old invite/removal forever. Exact replay
     * acknowledges only the new invitation; no restoration of old grants. */
    public function reinvite(Request $r,string $assignmentId,string $oldInviteId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $c=$this->signed($r,$actor,'pb3.assignment-reinvite.v1',[
            'version','operationId','assignmentId','ownerAccountId','recipientAccountId',
            'previousInviteId','previousRemovalHash','newInviteId','inviteContract','inviteSignature',
        ]);
        abort_unless($c['version']===1&&$c['assignmentId']===$assignmentId
            &&$c['ownerAccountId']===$actor->id&&$c['previousInviteId']===$oldInviteId
            &&$c['newInviteId']!==$oldInviteId&&is_string($c['previousRemovalHash'])
            &&preg_match('/^[a-f0-9]{64}$/D',$c['previousRemovalHash'])===1
            &&is_string($c['inviteContract'])&&is_string($c['inviteSignature']),422);
        foreach(['operationId','newInviteId','recipientAccountId'] as $k)P::uuid($c[$k]);
        $next=C::signed($c['inviteContract'],$c['inviteSignature'],$actor->account_spki,'pb3.assignment-invite.v1',[
            'version','inviteId','assignmentId','ownerAccountId','recipientAccountId','recipientKeyDigest','role','expiresAt','envelope',
        ]);
        abort_unless($next['inviteId']===$c['newInviteId']&&$next['recipientAccountId']===$c['recipientAccountId'],422);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($r,$actor,$c,$next,$assignmentId,$oldInviteId,$hash){
            $recipient=DB::table('identity_accounts')->where('id',$c['recipientAccountId'])->lockForUpdate()->first();
            $a=DB::table('assignment_records_v1')->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a&&$a->owner_account_id===$actor->id&&$recipient&&$recipient->status==='ready',404);
            $old=DB::table('assignment_invites_v1')->where('id',$oldInviteId)
                ->where('assignment_id',$assignmentId)->where('recipient_account_id',$recipient->id)->lockForUpdate()->first();
            abort_unless($old&&$old->owner_account_id===$actor->id,404);
            $prior=DB::table('assignment_member_reinvites_v1')->where('operation_id',$c['operationId'])->first();
            if($prior){
                abort_unless($prior->previous_invite_id===$oldInviteId&&hash_equals($prior->contract_hash,$hash),409);
                $i=DB::table('assignment_invites_v1')->where('id',$prior->new_invite_id)->first();
                abort_unless($i,409);
                return $this->sync->json(['inviteId'=>$i->id,'state'=>$i->state,'unchanged'=>true]);
            }
            $rm=DB::table('assignment_member_removals_v1')->where('invite_id',$oldInviteId)->first();
            abort_unless($old->state==='removed'&&$rm&&$rm->assignment_id===$a->id
                &&$rm->recipient_account_id===$recipient->id&&$rm->owner_account_id===$actor->id
                &&hash_equals($rm->contract_hash,$c['previousRemovalHash'])
                &&hash_equals(hash('sha256',$rm->contract_json),$rm->contract_hash)
                &&P::verify($actor->account_spki,"pb3.assignment-member-remove.v1\n".$rm->contract_json,$rm->owner_signature),409);
            abort_if(DB::table('assignment_member_reinvites_v1')->where('previous_invite_id',$oldInviteId)->exists(),409);
            abort_if(DB::table('assignment_invites_v1')->where('assignment_id',$a->id)
                ->where('recipient_account_id',$recipient->id)->where('state','!=','removed')->exists(),409);
            abort_unless($a->state==='active'&&R::filesOpen($a),409);
            C::invite($next,$actor->id,$assignmentId);
            $key=DB::table('account_exchange_keys')->where('account_id',$recipient->id)->first();
            abort_unless($key&&hash_equals($key->descriptor_hash,$next['recipientKeyDigest']),409);
            $previous=DB::table('assignment_member_reinvites_v1')->where('new_invite_id',$oldInviteId)->first();
            $epoch=($previous?(int)$previous->epoch:0)+1;
            abort_unless($epoch<=100,409);
            // Close all already-issued scoped grants before a new membership
            // can be accepted. Independent personal grants have NULL scope.
            foreach(['photo_access_grants','media_recipient_grants_v1'] as $table){
                DB::table($table)->where('assignment_id',$a->id)->where('state','active')
                    ->where(function($q)use($recipient){$q->where('owner_account_id',$recipient->id)
                        ->orWhere('recipient_account_id',$recipient->id);})
                    ->update(['state'=>'revoked','revoked_at'=>now(),'updated_at'=>now()]);
            }
            DB::table('assignment_invites_v1')->insert([
                'id'=>$next['inviteId'],'assignment_id'=>$a->id,'owner_account_id'=>$actor->id,
                'recipient_account_id'=>$recipient->id,'role'=>$next['role'],'recipient_key_digest'=>$next['recipientKeyDigest'],
                'state'=>'pending','contract_hash'=>hash('sha256',$c['inviteContract']),
                'contract_json'=>$c['inviteContract'],'owner_signature'=>$c['inviteSignature'],
                'expires_at'=>$next['expiresAt'],'created_at'=>now(),'updated_at'=>now(),
            ]);
            DB::table('assignment_member_reinvites_v1')->insert([
                'operation_id'=>$c['operationId'],'previous_invite_id'=>$oldInviteId,'new_invite_id'=>$next['inviteId'],
                'assignment_id'=>$a->id,'recipient_account_id'=>$recipient->id,'epoch'=>$epoch,
                'contract_hash'=>$hash,'contract_json'=>$r->json('contract'),'owner_signature'=>$r->json('signature'),'created_at'=>now(),
            ]);
            $notice=['schemaVersion'=>1,'eventId'=>(string)Str::uuid(),'eventType'=>'AssignmentInvitationCreated',
                'accountId'=>$recipient->id,'subjectType'=>'assignment_invite','subjectId'=>$next['inviteId'],
                'occurredAtMs'=>PhotoSync::nowMs(),'revision'=>1];
            abort_unless((new EventConsumer(new DatabaseEventInboxLedger()))
                ->ingest($notice,(string)$recipient->id)===EventAdmission::Accepted,503);
            return $this->sync->json(['inviteId'=>$next['inviteId'],'state'=>'pending','unchanged'=>false],201);
        },3);
    }

    /** Owner/recipient scoped signed chain for the current invitation. */
    private static function reinviteChain(object $i):array
    {
        $last=DB::table('assignment_member_reinvites_v1')->where('new_invite_id',$i->id)->first();
        if(!$last)return [];
        return DB::table('assignment_member_reinvites_v1')->where('assignment_id',$last->assignment_id)
            ->where('recipient_account_id',$last->recipient_account_id)->where('epoch','<=',$last->epoch)
            ->orderBy('epoch')->limit(100)->get(['contract_json','owner_signature'])
            ->map(static fn($e)=>['contract'=>$e->contract_json,'signature'=>$e->owner_signature])->all();
    }

    /**
     * Owner-only authoritative invitation roster. This is a READ endpoint,
     * never a role grant or evidence that an existing media DEK is revoked.
     * Return the original owner-signed invite for independent client checks;
     * server-derived consent status is explicitly not owner-signed.
     */
    public function participants(Request $r,string $assignmentId)
    {
        [$actor]=$this->sync->actor($r);
        P::uuid($assignmentId);
        $a=DB::table('assignment_records_v1')
            ->where('id',$assignmentId)
            ->where('owner_account_id',$actor->id)->first();
        abort_unless($a,404); // never disclose other accounts' recipient graph
        R::requireAvailable($a);
        $after=$r->query('after');
        if($after!==null){
            abort_unless(is_string($after),422);
            P::uuid($after);
        }
        $now=PhotoSync::nowMs();
        $q=DB::table('assignment_invites_v1 as i')
            ->leftJoin('assignment_member_removals_v1 as rev',
                'rev.invite_id','=','i.id')
            ->where('i.assignment_id',$a->id);
        if($after!==null)$q->where('i.id','>',$after);
        $rows=$q->orderBy('i.id')->limit(51)->get([
            'i.id','i.recipient_account_id','i.role','i.state','i.expires_at',
            'i.contract_json','i.owner_signature',
            'rev.contract_json as removal_contract',
            'rev.owner_signature as removal_signature',
        ]);
        $more=$rows->count()>50;
        $page=$rows->take(50);
        return $this->sync->json([
            'items'=>$page->map(static fn($x)=>[
                'inviteId'=>$x->id,
                'recipientAccountId'=>$x->recipient_account_id,
                'role'=>$x->role,'state'=>$x->state,
                'expiresAt'=>(int)$x->expires_at,
                'expired'=>$x->state==='pending'&&(int)$x->expires_at<=$now,
                'contract'=>$x->contract_json,
                'signature'=>$x->owner_signature,
                'removalContract'=>$x->removal_contract,
                'removalSignature'=>$x->removal_signature,
                'reinvited'=>DB::table('assignment_member_reinvites_v1')->where('previous_invite_id',$x->id)->exists(),
            ])->all(),
            'nextCursor'=>$more?$page->last()->id:null,
            'serverNowMs'=>$now,
        ]);
    }

    public function inbox(Request $r)
    {
        [$actor]=$this->sync->actor($r);
        $after=$r->query('after');
        if($after!==null){
            abort_unless(is_string($after),422);
            P::uuid($after);
        }
        $q=DB::table('assignment_invites_v1 as i')
            ->join('assignment_records_v1 as a','a.id','=','i.assignment_id')
            ->join('identity_accounts as o','o.id','=','i.owner_account_id')
            ->where('i.recipient_account_id',$actor->id)
            ->whereNotExists(static function($rev){
                $rev->selectRaw('1')
                    ->from('assignment_member_removals_v1 as rm')
                    ->whereColumn('rm.invite_id','i.id');
            })
            ->where(function($q):void {
                $q->whereNull('a.assignment_access_until')
                  ->orWhere('a.assignment_access_until','>',PhotoSync::nowMs());
            })
            ->where(function($q):void {
                $q->where('i.state','accepted')->orWhere(function($pending):void {
                    $pending->where('i.state','pending')
                        ->where('i.expires_at','>',PhotoSync::nowMs())
                        ->where('a.state','active')
                        ->where(function($w):void{
                            $w->whereNull('a.files_access_until')
                              ->orWhere('a.files_access_until','>',PhotoSync::nowMs());
                        });
                });
            });
        if($after!==null)$q->where('i.id','>',$after);
        $rows=$q->orderBy('i.id')->limit(51)
            ->get(['i.id','i.assignment_id','i.state','i.role',
              'i.contract_json','i.owner_signature','i.expires_at',
              'o.account_spki','i.owner_account_id']);
        $more=$rows->count()>50;
        $page=$rows->take(50);
        return $this->sync->json([
            'items'=>$page->map(static fn($x)=>[
                'inviteId'=>$x->id,'assignmentId'=>$x->assignment_id,
                'ownerAccountId'=>$x->owner_account_id,
                'ownerAccountSpki'=>$x->account_spki,
                'role'=>$x->role,'state'=>$x->state,
                'expiresAt'=>(int)$x->expires_at,
                'contract'=>$x->contract_json,'signature'=>$x->owner_signature,
                'reinviteChain'=>self::reinviteChain($x),
            ])->values()->all(),
            'nextCursor'=>$more?$page->last()->id:null,
        ]);
    }

    /**
     * Recipient-only immutable owner-signed removal notices. A removed person
     * may read the proof of exclusion, never assignment plaintext/policy,
     * E2EE grants, another person's roster or the original private envelope.
     * This endpoint is not an invitation, ACK, rejoin or source of read ACL.
     */
    public function removalNotices(Request $r)
    {
        [$actor]=$this->sync->actor($r);
        $after=$r->query('after');
        if($after!==null){
            abort_unless(is_string($after),422);
            P::uuid($after);
        }
        $q=DB::table('assignment_member_removals_v1 as rm')
            ->join('assignment_invites_v1 as i','i.id','=','rm.invite_id')
            ->join('identity_accounts as o','o.id','=','rm.owner_account_id')
            ->where('rm.recipient_account_id',$actor->id)
            ->where('i.recipient_account_id',$actor->id)
            ->whereColumn('i.assignment_id','rm.assignment_id')
            ->whereColumn('i.owner_account_id','rm.owner_account_id');
        if($after!==null)$q->where('rm.invite_id','>',$after);
        $rows=$q->orderBy('rm.invite_id')->limit(51)->get([
            'rm.invite_id','rm.assignment_id','rm.owner_account_id',
            'rm.recipient_account_id',
            'rm.contract_json as removal_contract',
            'rm.owner_signature as removal_signature',
            'i.contract_json as invitation_contract',
            'i.owner_signature as invitation_signature',
            'o.account_spki as owner_account_spki',
        ]);
        $more=$rows->count()>50;
        $page=$rows->take(50);
        return $this->sync->json([
            'items'=>$page->map(static fn($x)=>[
                'inviteId'=>$x->invite_id,'assignmentId'=>$x->assignment_id,
                'ownerAccountId'=>$x->owner_account_id,
                'recipientAccountId'=>$x->recipient_account_id,
                'ownerAccountSpki'=>$x->owner_account_spki,
                'invitationContract'=>$x->invitation_contract,
                'invitationSignature'=>$x->invitation_signature,
                'removalContract'=>$x->removal_contract,
                'removalSignature'=>$x->removal_signature,
            ])->values()->all(),
            'nextCursor'=>$more?$page->last()->invite_id:null,
        ]);
    }

    /** Owner-only compare-and-swap of a signed invitation. New consent is
     * bound to the replacement contract; previous media read grants close. */
    public function changeMemberRole(Request $r,string $assignmentId,string $inviteId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $c=$this->signed($r,$actor,'pb3.assignment-member-role.v1',[
            'version','operationId','assignmentId','inviteId','previousInviteHash','inviteContract','inviteSignature',
        ]);
        abort_unless($c['version']===1&&$c['assignmentId']===$assignmentId&&$c['inviteId']===$inviteId
            &&is_string($c['previousInviteHash'])&&preg_match('/^[a-f0-9]{64}$/D',$c['previousInviteHash'])===1
            &&is_string($c['inviteContract'])&&is_string($c['inviteSignature']),422);
        P::uuid($c['operationId']);
        $next=C::signed($c['inviteContract'],$c['inviteSignature'],$actor->account_spki,'pb3.assignment-invite.v1',[
            'version','inviteId','assignmentId','ownerAccountId','recipientAccountId','recipientKeyDigest','role','expiresAt','envelope',
        ]);
        abort_unless($next['inviteId']===$inviteId,422);
        $hash=hash('sha256',$r->json('contract'));
        $nextHash=hash('sha256',$c['inviteContract']);
        return DB::transaction(function()use($r,$actor,$c,$next,$hash,$nextHash,$assignmentId,$inviteId){
            DB::table('identity_accounts')->where('id',$actor->id)->lockForUpdate()->first();
            $a=DB::table('assignment_records_v1')->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a&&$a->owner_account_id===$actor->id,404);
            $i=DB::table('assignment_invites_v1')->where('id',$inviteId)->where('assignment_id',$assignmentId)
                ->where('owner_account_id',$actor->id)->lockForUpdate()->first();
            abort_unless($i&&$i->recipient_account_id===$next['recipientAccountId'],404);
            abort_if(DB::table('assignment_member_removals_v1')->where('invite_id',$inviteId)->exists(),409);
            $old=DB::table('assignment_member_role_events_v1')->where('operation_id',$c['operationId'])->first();
            if($old){
                abort_unless($old->invite_id===$inviteId&&hash_equals($old->contract_hash,$hash)
                    &&hash_equals($i->contract_hash,$nextHash),409);
                return $this->sync->json(['inviteId'=>$inviteId,'state'=>$i->state,'unchanged'=>true]);
            }
            C::invite($next,$actor->id,$assignmentId);
            abort_unless($a->state==='active'&&R::filesOpen($a)
                &&in_array($i->state,['pending','accepted'],true)&&$i->role!==$next['role']
                &&hash_equals($i->contract_hash,$c['previousInviteHash']),409);
            abort_if(DB::table('assignment_member_role_events_v1')->where('invite_id',$inviteId)
                ->where(function($q)use($nextHash){$q->where('previous_invite_hash',$nextHash)->orWhere('next_invite_hash',$nextHash);})->exists(),409);
            $key=DB::table('account_exchange_keys')->where('account_id',$i->recipient_account_id)->first();
            abort_unless($key&&hash_equals($key->descriptor_hash,$next['recipientKeyDigest']),409);
            DB::table('assignment_member_role_events_v1')->insert([
                'operation_id'=>$c['operationId'],'invite_id'=>$inviteId,
                'previous_invite_hash'=>$i->contract_hash,'next_invite_hash'=>$nextHash,
                'previous_contract'=>$i->contract_json,'previous_signature'=>$i->owner_signature,
                'previous_acceptance'=>$i->accepted_contract,'previous_acceptance_signature'=>$i->accepted_signature,
                'contract_hash'=>$hash,'contract_json'=>$r->json('contract'),'owner_signature'=>$r->json('signature'),
                'created_at'=>now(),
            ]);
            // Do not silently re-enable earlier owner-issued grants on reacceptance.
            DB::table('media_recipient_grants_v1')->where('assignment_id',$assignmentId)
                ->where('owner_account_id',$actor->id)->where('recipient_account_id',$i->recipient_account_id)
                ->where('state','active')->update(['state'=>'revoked','revoked_at'=>now(),'updated_at'=>now()]);
            // Scoped contributor-to-curator grants are also invalidated by
            // either participant's role replacement, without revoking reports to the owner.
            DB::table('media_recipient_grants_v1')->where('assignment_id',$assignmentId)
                ->where('recipient_account_id','!=',$actor->id)
                ->where(function($q)use($i){$q->where('owner_account_id',$i->recipient_account_id)
                    ->orWhere('recipient_account_id',$i->recipient_account_id);})
                ->where('state','active')->update(['state'=>'revoked','revoked_at'=>now(),'updated_at'=>now()]);
            DB::table('assignment_invites_v1')->where('id',$inviteId)->update([
                'role'=>$next['role'],'state'=>'pending','recipient_key_digest'=>$next['recipientKeyDigest'],
                'contract_hash'=>$nextHash,'contract_json'=>$c['inviteContract'],'owner_signature'=>$c['inviteSignature'],
                'expires_at'=>$next['expiresAt'],'accepted_operation_id'=>null,'accepted_contract'=>null,
                'accepted_signature'=>null,'accepted_at'=>null,'updated_at'=>now(),
            ]);
            return $this->sync->json(['inviteId'=>$inviteId,'state'=>'pending','unchanged'=>false]);
        },3);
    }

    public function accept(Request $r,string $assignmentId,string $inviteId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $raw=$r->json('contract');
        $candidate=is_string($raw)?json_decode($raw,true):null;
        $v2=($candidate['version']??null)===2;
        $keys=['version','action','inviteId','assignmentId','recipientAccountId','operationId'];
        if($v2)$keys[]='inviteContractHash';
        $c=$this->signed($r,$actor,$v2?'pb3.assignment-accept.v2':'pb3.assignment-accept.v1',$keys);
        C::acceptance($c,$actor->id,$assignmentId,$inviteId);
        return DB::transaction(function()use($actor,$c,$assignmentId,$inviteId,$r){
            $a=DB::table('assignment_records_v1')
                ->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a,404);
            $invite=DB::table('assignment_invites_v1')
                ->where('id',$inviteId)->where('assignment_id',$a->id)
                ->where('recipient_account_id',$actor->id)->lockForUpdate()->first();
            abort_unless($invite,404);
            abort_if(DB::table('assignment_member_removals_v1')
                ->where('invite_id',$inviteId)->exists(),409);
            if($c['version']===2){
                abort_unless(hash_equals($invite->contract_hash,$c['inviteContractHash']),409);
            }else{
                abort_if(DB::table('assignment_member_role_events_v1')->where('invite_id',$inviteId)->exists()
                    ||DB::table('assignment_member_reinvites_v1')->where('new_invite_id',$inviteId)->exists(),409);
            }
            // Accepted operation replay is idempotent even after the invite
            // expired or the assignment was finished; new consent is not.
            if($invite->state==='accepted'){
                abort_unless($invite->accepted_operation_id===$c['operationId']
                  &&hash_equals(hash('sha256',$invite->accepted_contract),
                    hash('sha256',$r->json('contract'))),409);
                return $this->sync->json(['inviteId'=>$inviteId,
                  'state'=>'accepted','unchanged'=>true]);
            }
            abort_unless($a->state==='active'&&R::filesOpen($a),409);
            abort_if($invite->expires_at<=PhotoSync::nowMs(),410);
            abort_unless($invite->state==='pending',409);
            DB::table('assignment_invites_v1')->where('id',$inviteId)->update([
                'state'=>'accepted','accepted_at'=>now(),
                'accepted_operation_id'=>$c['operationId'],
                'accepted_contract'=>$r->json('contract'),
                'accepted_signature'=>$r->json('signature'),
                'updated_at'=>now(),
            ]);
            return $this->sync->json(['inviteId'=>$inviteId,
              'state'=>'accepted','unchanged'=>false]);
        },3);
    }

    /**
     * Owner-signed and durable. Removes live assignment membership, NOT the
     * original consent record, any independent personal share or ciphertext.
     * A replay of the SAME signed command ACKs after finish or retention.
     */
    public function removeMember(Request $r,string $assignmentId,string $inviteId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $c=$this->signed($r,$actor,'pb3.assignment-member-remove.v1',[
            'version','action','operationId','assignmentId',
            'inviteId','ownerAccountId','recipientAccountId',
        ]);
        C::memberRemoval($c,$actor->id,$assignmentId,$inviteId);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($actor,$c,$assignmentId,$inviteId,$hash,$r){
            $a=DB::table('assignment_records_v1')
                ->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a&&$a->owner_account_id===$actor->id,404);
            $invite=DB::table('assignment_invites_v1')
                ->where('id',$inviteId)
                ->where('assignment_id',$assignmentId)
                ->where('owner_account_id',$actor->id)
                ->where('recipient_account_id',$c['recipientAccountId'])
                ->lockForUpdate()->first();
            abort_unless($invite,404);
            $existing=DB::table('assignment_member_removals_v1')
                ->where('invite_id',$inviteId)->first();
            if($existing){
                abort_unless($existing->operation_id===$c['operationId']
                    &&hash_equals($existing->contract_hash,$hash),409);
                // Immutable signed removal outranks a stale mutable invite
                // row after a migration/recovery. Exact replay repairs the
                // projection but never destroys original consent or media.
                if($invite->state!=='removed'){
                    DB::table('assignment_invites_v1')
                        ->where('id',$inviteId)
                        ->update(['state'=>'removed','updated_at'=>now()]);
                }
                return $this->sync->json([
                    'inviteId'=>$inviteId,'state'=>'removed','unchanged'=>true,
                ]);
            }
            // Cancel pending invitations too, but never silently re-add an
            // invitation whose original owner signed removal is recorded.
            abort_unless(in_array($invite->state,['pending','accepted'],true),409);
            DB::table('assignment_member_removals_v1')->insert([
                'operation_id'=>$c['operationId'],
                'assignment_id'=>$assignmentId,
                'invite_id'=>$inviteId,
                'owner_account_id'=>$actor->id,
                'recipient_account_id'=>$c['recipientAccountId'],
                'contract_hash'=>$hash,
                'contract_json'=>$r->json('contract'),
                'owner_signature'=>$r->json('signature'),
                'created_at'=>now(),
            ]);
            DB::table('assignment_invites_v1')->where('id',$inviteId)->update([
                'state'=>'removed','updated_at'=>now(),
            ]);
            return $this->sync->json([
                'inviteId'=>$inviteId,'state'=>'removed','unchanged'=>false,
            ]);
        },3);
    }

    public function submit(Request $r,string $assignmentId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $c=$this->signed($r,$actor,'pb3.assignment-submit.v1',[
            'version','submissionId','operationId','assignmentId',
            'contributorAccountId','photoId','photoGrantId','policyRevision','kind',
        ]);
        C::submission($c,$actor->id,$assignmentId);
        $hash=hash('sha256',$r->json('contract'));
        return DB::transaction(function()use($c,$actor,$hash,$r,$assignmentId){
            $a=DB::table('assignment_records_v1')
                ->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a,404);
            // An already-committed signed submission must ACK after finish,
            // expiry or later grant revocation. This returns only the caller's
            // receipt; it never restores ciphertext or revoked read grants.
            $existing=DB::table('assignment_submissions_v1')
                ->where('id',$c['submissionId'])->first();
            if($existing){
                abort_unless($existing->assignment_id===$assignmentId
                  &&$existing->contributor_account_id===$actor->id
                  &&hash_equals($existing->contract_hash,$hash),409);
                return $this->sync->json(['submissionId'=>$existing->id,'unchanged'=>true]);
            }
            abort_unless($a->state==='active'
                &&R::filesOpen($a)
                &&$c['policyRevision']<=(int)$a->policy_revision
                &&\App\Assignments\AssignmentGrantScope::permitsMedia($a,'photo')
                &&S::permitsNow($a),409);
            $joined=DB::table('assignment_invites_v1')->where('assignment_id',$a->id)
                ->where('recipient_account_id',$actor->id)->where('role','contributor')
                ->where('state','accepted')
                ->whereNotExists(static function($rev){
                    $rev->selectRaw('1')
                        ->from('assignment_member_removals_v1 as rm')
                        ->whereColumn('rm.invite_id','assignment_invites_v1.id');
                })->first();
            abort_unless($joined,403);
            $photo=DB::table('photo_records')->where('id',$c['photoId'])
                ->where('account_id',$actor->id)->first();
            abort_unless($photo&&$photo->state==='active'
                &&$photo->expires_at>PhotoSync::nowMs(),404);
            $photoContract=json_decode($photo->contract_json,true,32,JSON_THROW_ON_ERROR);
            abort_unless(\App\Assignments\AssignmentGrantScope::permitsImport($a)
                ||($photoContract['version']??null)===2,409);
            if(($photoContract['version']??null)===2){
                // An assignment-scoped capture must never be re-bound to an
                // unrelated assignment, even with an otherwise valid grant.
                $capture=$photoContract['capture']??[];
                $signedPolicy=$c['policyRevision']===1
                    ?$a->contract_json
                    :DB::table('assignment_policy_events_v1')
                        ->where('assignment_id',$assignmentId)
                        ->where('to_revision',$c['policyRevision'])
                        ->value('contract_json');
                $historical=is_string($signedPolicy)?json_decode($signedPolicy,true,32,JSON_THROW_ON_ERROR):null;
                abort_unless(is_string($signedPolicy)
                    &&in_array('photo',$historical['allowedMedia']??[],true)
                    &&($capture['assignmentId']??null)===$assignmentId
                    &&($capture['ownerAccountId']??null)===$a->owner_account_id
                    &&($capture['policyRevision']??null)===$c['policyRevision']
                    &&hash_equals(hash('sha256',$signedPolicy),
                        (string)($capture['policyHash']??'')),409);
            }
            $grant=DB::table('photo_access_grants')
                ->where('id',$c['photoGrantId'])->where('photo_id',$photo->id)
                ->where('owner_account_id',$actor->id)
                ->where('recipient_account_id',$a->owner_account_id)
                ->where('state','active')->first();
            abort_unless($grant&&$grant->expires_at>PhotoSync::nowMs()
                &&($grant->assignment_id===null
                    ||$grant->assignment_id===$assignmentId),403);
            abort_if(DB::table('assignment_submissions_v1')
                ->where('photo_id',$c['photoId'])->orWhere('operation_id',$c['operationId'])
                ->exists(),409);
            DB::table('assignment_submissions_v1')->insert([
                'id'=>$c['submissionId'],'assignment_id'=>$assignmentId,
                'contributor_account_id'=>$actor->id,'photo_id'=>$photo->id,
                'photo_grant_id'=>$grant->id,'operation_id'=>$c['operationId'],
                'policy_revision'=>$c['policyRevision'],'contract_hash'=>$hash,
                'contract_json'=>$r->json('contract'),'contributor_signature'=>$r->json('signature'),
                'created_at'=>now(),'file_number'=>\App\Assignments\AssignmentFileNumber::allocate($a->id),
            ]);
            return $this->sync->json(['submissionId'=>$c['submissionId'],
              'unchanged'=>false],201);
        },3);
    }

    public function submissions(Request $r,string $assignmentId)
    {
        [$actor]=$this->sync->actor($r);
        $assignment=$this->assignment($assignmentId);
        abort_unless($assignment->owner_account_id===$actor->id,404);
        abort_unless(R::filesOpen($assignment),404);
        $after=$r->query('after');
        if($after!==null){
            abort_unless(is_string($after),422);
            P::uuid($after);
        }
        $query=DB::table('assignment_submissions_v1 as s')
            ->join('photo_records as p','p.id','=','s.photo_id')
            ->join('photo_access_grants as g','g.id','=','s.photo_grant_id')
            ->where('s.assignment_id',$assignmentId)
            ->whereColumn('p.account_id','s.contributor_account_id')
            ->whereColumn('g.photo_id','s.photo_id')
            ->whereColumn('g.owner_account_id','s.contributor_account_id')
            ->where('g.recipient_account_id',$assignment->owner_account_id)
            ->whereExists(function($member)use($assignment){
                $member->selectRaw('1')->from('assignment_invites_v1 as i')
                    ->whereColumn('i.assignment_id','s.assignment_id')
                    ->whereColumn('i.recipient_account_id','s.contributor_account_id')
                    ->where('i.owner_account_id',$assignment->owner_account_id)
                    ->where('i.role','contributor')
                    ->where('i.state','accepted')
                        ->whereNotExists(static function($rev){
                            $rev->selectRaw('1')
                                ->from('assignment_member_removals_v1 as rm')
                                ->whereColumn('rm.invite_id','i.id');
                        });
            })
            ->where('p.state','active')->where('p.expires_at','>',PhotoSync::nowMs())
            ->where('g.state','active')->where('g.expires_at','>',PhotoSync::nowMs());
        if($after!==null)$query->where('s.id','>',$after);
        $rows=$query->orderBy('s.id')->limit(51)
            ->get(['s.id','s.photo_id','s.photo_grant_id','s.contributor_account_id',
                // Immutable account-signed consent evidence. Never plaintext media/DEK.
                's.policy_revision','s.contract_json','s.contract_hash',
                's.contributor_signature','s.file_number']);
        $numbered=\App\Assignments\AssignmentFileNumber::enabled($assignment);
        $more=$rows->count()>50;
        $items=$rows->take(50)->map(static fn($x)=>[
            'submissionId'=>$x->id,'photoId'=>$x->photo_id,
            'photoGrantId'=>$x->photo_grant_id,
            'contributorAccountId'=>$x->contributor_account_id,
            'policyRevision'=>(int)$x->policy_revision,
            'contract'=>$x->contract_json,
            'contractHash'=>$x->contract_hash,
            'signature'=>$x->contributor_signature,
            ...($numbered&&$x->file_number!==null?['assignmentFileNumber'=>(int)$x->file_number]:[]),
        ])->values()->all();
        return $this->sync->json([
            'items'=>$items,
            'nextCursor'=>$more&&$items!==[]?end($items)['submissionId']:null,
        ]);
    }
}
