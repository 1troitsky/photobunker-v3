<?php
declare(strict_types=1);

namespace App\Http\Controllers;

use App\Assignments\AssignmentContract as C;
use App\Assignments\AssignmentSchedule as S;
use App\Assignments\AssignmentRetention as R;
use App\Identity\Protocol as P;
use App\Photo\PhotoSync;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Explicit opt-in v3 media policy + independently authorized recipient grant.
 * No photos/v1 contract, captures, or legacy grants are widened.
 */
final class AssignmentMediaSubmissionController extends Controller
{
    public function __construct(private readonly PhotoSync $sync){}

    private function assignment(string $id):object
    {
        P::uuid($id);
        $row=DB::table('assignment_records_v1')->where('id',$id)->first();
        abort_unless($row,404);
        return $row;
    }

    public function create(Request $r,string $assignmentId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $raw=P::exact($r->json()->all(),['contract','signature']);
        abort_unless(is_string($raw['contract'])
            &&is_string($raw['signature']),422);
        $candidate=json_decode($raw['contract'],true,32);
        $v2=is_array($candidate)&&($candidate['version']??null)===2;
        $v3=is_array($candidate)&&($candidate['version']??null)===3;
        $v4=is_array($candidate)&&($candidate['version']??null)===4;
        $keys=[
            'version','submissionId','operationId','assignmentId',
            'contributorAccountId','mediaId','mediaGrantId',
            'mediaContractHash','policyRevision','policyHash','kind',
        ];
        if($v2||$v4)array_push($keys,'captureContract','captureSignature');
        $d=C::signed($raw['contract'],$raw['signature'],
            $actor->account_spki,$v4
                ?'pb3.assignment-media-submit.v4'
                :($v3?'pb3.assignment-media-submit.v3'
                    :($v2?'pb3.assignment-media-submit.v2'
                        :'pb3.assignment-media-submit.v1')),$keys);
        C::mediaSubmission($d,$actor->id,$assignmentId);
        $hash=hash('sha256',$raw['contract']);

        return DB::transaction(function()use($r,$actor,$d,$hash,$assignmentId){
            $a=DB::table('assignment_records_v1')
                ->where('id',$assignmentId)->lockForUpdate()->first();
            abort_unless($a,404);
            // Lost ACK remains idempotent even after assignment finish,
            // grant expiry or revocation: receipt does not restore access.
            $previous=DB::table('assignment_media_submissions_v1')
                ->where('id',$d['submissionId'])
                ->orWhere('operation_id',$d['operationId'])->first();
            if($previous){
                abort_unless($previous->id===$d['submissionId']
                    &&$previous->assignment_id===$assignmentId
                    &&$previous->contributor_account_id===$actor->id
                    &&hash_equals($previous->contract_hash,$hash),409);
                return $this->sync->json([
                    'submissionId'=>$previous->id,'unchanged'=>true,
                ]);
            }
            $now=PhotoSync::nowMs();
            abort_unless($a->state==='active'
                &&R::filesOpen($a,$now)
                &&S::permits($a,$now)
                &&(int)$a->policy_revision===$d['policyRevision'],409);
            // V3 is imported P2 PhotoMediaFile consent without a camera claim.
            // V4 requires an additional contributor account-signed camera
            // capture assertion; it is NOT hardware/GPS provenance attestation.
            // Legacy photo_records + existing v1/v2 AV semantics stay intact.
            // Photo-only root assignments remain legitimately photo-capable.
            $p2Photo=in_array($d['version'],[3,4],true);
            $policy=$a->latest_policy_contract??$a->contract_json;
            abort_unless(is_string($policy),409);
            $p=json_decode($policy,true,32,JSON_THROW_ON_ERROR);
            $v=$p['version']??null;
            if($p2Photo){
                abort_unless(in_array($v,[1,2,3,4,5,6,7,8,9,10,11,12],true)
                    &&hash_equals(hash('sha256',$policy),$d['policyHash']),409);
                if((int)$a->policy_revision===1){
                    abort_unless($a->latest_policy_contract===null
                        &&($p['assignmentId']??null)===$a->id
                        &&($p['ownerAccountId']??null)===$a->owner_account_id
                        &&P::verify(DB::table('identity_accounts')
                            ->where('id',$a->owner_account_id)
                            ->value('account_spki'),
                            "pb3.assignment.v1\n".$policy,
                            $a->owner_signature),409);
                }else{
                    $ownerSpki=DB::table('identity_accounts')
                        ->where('id',$a->owner_account_id)->value('account_spki');
                    abort_unless($a->latest_policy_contract!==null
                        &&is_string($ownerSpki)
                        &&($p['toPolicyRevision']??null)===$d['policyRevision']
                        &&P::verify($ownerSpki,
                            "pb3.assignment-policy.v".$v."\n".$policy,
                            $a->latest_policy_signature),409);
                }
                abort_unless($v<3 ||(
                    is_array($p['allowedMedia']??null)
                    &&C::allowedMedia($p['allowedMedia'],true,$v>=6)
                    &&in_array('photo',$p['allowedMedia'],true)),409);
            }else{
                // Older signed AV versions still require explicit v3+ opt-in.
                abort_unless(in_array($v,[3,4,5,6,7,8,9,10,11,12],true)
                    &&is_array($p['allowedMedia']??null)
                    &&C::allowedMedia($p['allowedMedia'],true,$v>=6)
                    &&in_array($d['kind'],$p['allowedMedia'],true)
                    &&($p['toPolicyRevision']??null)===$d['policyRevision']
                    &&hash_equals(hash('sha256',$policy),
                        $d['policyHash']),409);
            }
            abort_unless(\App\Assignments\AssignmentGrantScope::permitsImport($a)
                ||in_array($d['version'],[2,4],true),409);
            $membership=DB::table('assignment_invites_v1')
                ->where('assignment_id',$assignmentId)
                ->where('recipient_account_id',$actor->id)
                ->where('role','contributor')->where('state','accepted')
                ->whereNotExists(static function($rev){
                    $rev->selectRaw('1')->from('assignment_member_removals_v1 as rm')
                        ->whereColumn('rm.invite_id','assignment_invites_v1.id');
                })->first();
            abort_unless($membership,403);

            $media=DB::table('media_files_v1')
                ->where('id',$d['mediaId'])
                ->where('account_id',$actor->id)->first();
            abort_unless($media&&$media->state==='active'
                &&$media->expires_at>$now,404);
            abort_unless($media->media_type===$d['kind']
                &&hash_equals($media->contract_hash,
                    $d['mediaContractHash']),409);

            $capture=null;
            if(in_array($d['version'],[2,4],true)){
                abort_unless(is_string($d['captureContract']??null)
                    &&is_string($d['captureSignature']??null),422);
                $capture=C::signed($d['captureContract'],
                    $d['captureSignature'],$actor->account_spki,
                    'pb3.assignment-media-capture.v1',[
                        'version','assignmentId','ownerAccountId',
                        'contributorAccountId','policyRevision','policyHash',
                        'mediaId','mediaContractHash','mediaType',
                        'startedAt','finishedAt',
                    ]);
                C::mediaCapture($capture,$actor->id,$assignmentId);
                abort_unless($capture['ownerAccountId']===$a->owner_account_id
                    &&$capture['mediaId']===$media->id
                    &&$capture['mediaType']===$media->media_type
                    &&$capture['policyRevision']===$d['policyRevision']
                    &&hash_equals($capture['policyHash'],$d['policyHash'])
                    &&hash_equals($capture['mediaContractHash'],
                        $media->contract_hash)
                    &&S::permits($a,$capture['startedAt'])
                    &&S::permits($a,$capture['finishedAt']),409);
                // Server acceptance of the signed policy predates capture.
                // Allow only bounded client clock skew. Neither this check
                // nor the account signature attests real-world recording time.
                // Photo-only roots use their already signed creation as the
                // policy's initial acceptance; AV v2 still requires an
                // explicit signed policy amendment event.
                $policyAccepted=$d['policyRevision']===1&&$p2Photo
                    ?(strtotime((string)$a->created_at)*1000)
                    :DB::table('assignment_policy_events_v1')
                        ->where('assignment_id',$assignmentId)
                        ->where('to_revision',$d['policyRevision'])
                        ->value('occurred_at_ms');
                abort_unless($policyAccepted!==null
                    &&$policyAccepted!==false
                    &&$capture['startedAt']>=(int)$policyAccepted-120000,409);
            }

            // A valid, live grant must be for THIS immutable ciphertext,
            // supplied by THIS contributor, and addressed to THIS owner.
            $grant=DB::table('media_recipient_grants_v1')
                ->where('id',$d['mediaGrantId'])
                ->where('media_id',$media->id)
                ->where('owner_account_id',$actor->id)
                ->where('recipient_account_id',$a->owner_account_id)
                ->where('state','active')->first();
            abort_unless($grant&&$grant->expires_at>$now
                &&($p2Photo
                    ?($grant->assignment_id===$assignmentId)
                    :($grant->assignment_id===null
                        ||$grant->assignment_id===$assignmentId))
                &&$grant->expires_at<=$media->expires_at
                &&hash_equals($grant->media_contract_hash,
                    $media->contract_hash),403);
            if($p2Photo){
                // v1 personal grants are NOT sufficient for a Photo
                // assignment receipt. The contributor must separately sign
                // an assignment-scoped v2 E2EE grant to this owner.
                $g=json_decode($grant->contract_json,true,32);
                $gOwner=DB::table('identity_accounts')
                    ->where('id',$actor->id)->value('account_spki');
                abort_unless(is_array($g)&&($g['version']??null)===2
                    &&($g['scope']??null)==='read'
                    &&($g['assignmentId']??null)===$assignmentId
                    &&($g['mediaId']??null)===$media->id
                    &&($g['mediaContractHash']??null)===$media->contract_hash
                    &&($g['ownerAccountId']??null)===$actor->id
                    &&($g['recipientAccountId']??null)===$a->owner_account_id
                    &&($g['grantId']??null)===$grant->id
                    &&($g['expiresAt']??null)===(int)$grant->expires_at
                    &&hash_equals(hash('sha256',$grant->contract_json),
                        $grant->contract_hash)
                    &&is_string($gOwner)
                    &&P::verify($gOwner,"pb3.media-grant.v2\n".
                        $grant->contract_json,$grant->account_signature),403);
            }
            abort_if(DB::table('assignment_media_submissions_v1')
                ->where('media_id',$media->id)->exists(),409);
            DB::table('assignment_media_submissions_v1')->insert([
                'id'=>$d['submissionId'],'assignment_id'=>$assignmentId,
                'contributor_account_id'=>$actor->id,
                'media_id'=>$media->id,'media_grant_id'=>$grant->id,
                'media_type'=>$d['kind'],
                'operation_id'=>$d['operationId'],
                'contract_hash'=>$hash,'contract_json'=>$r->json('contract'),
                'contributor_signature'=>$r->json('signature'),
                'policy_revision'=>$d['policyRevision'],
                'policy_hash'=>$d['policyHash'],
                'media_contract_hash'=>$media->contract_hash,
                'capture_contract_json'=>in_array($d['version'],[2,4],true)
                    ?$d['captureContract']:null,
                'capture_signature'=>in_array($d['version'],[2,4],true)
                    ?$d['captureSignature']:null,
                'created_at'=>now(),'file_number'=>\App\Assignments\AssignmentFileNumber::allocate($a->id),
            ]);
            return $this->sync->json([
                'submissionId'=>$d['submissionId'],'unchanged'=>false,
            ],201);
        },3);
    }

    /**
     * Own ciphertext needs no self-grant. Register an independently signed
     * capture assertion after media upload, without changing its DEK or bytes.
     * This is a client assertion, not hardware/time/GPS attestation.
     */
    public function registerOwnedCapture(Request $r,string $assignmentId)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $raw=P::exact($r->json()->all(),['contract','signature']);
        abort_unless(is_string($raw['contract'])&&is_string($raw['signature']),422);
        // Imports have a distinct signature domain and no capture-time claim.
        // Never reinterpret an imported file as a camera capture.
        $shape=json_decode($raw['contract'],true,32);
        if(($shape['source']??null)==='replace'){
            [$receipt,$status]=app(\App\Assignments\AssignmentOwnedReplacement::class)
                ->accept($actor,$assignmentId,$raw);
            return $this->sync->json($receipt,$status);
        }
        $import=($shape['source']??null)==='import';
        $edit=($shape['source']??null)==='edit';
        $c=C::signed($raw['contract'],$raw['signature'],$actor->account_spki,
            $edit?'pb3.assignment-owned-edit.v1':($import?'pb3.assignment-owned-import.v1':'pb3.assignment-media-capture.v1'),[
                'version','assignmentId','ownerAccountId',
                ...($import||$edit?['source']:['contributorAccountId']),
                'policyRevision','policyHash','mediaId','mediaContractHash','mediaType',
                ...($edit?['sourceMediaId']:($import?[]:['startedAt','finishedAt'])),
            ]);
        if($import||$edit){
            abort_unless($c['version']===1&&$c['source']===($edit?'edit':'import')
                &&$c['assignmentId']===$assignmentId
                &&is_int($c['policyRevision'])&&$c['policyRevision']>=1&&$c['policyRevision']<=1001
                &&in_array($c['mediaType'],['photo','video','audio'],true),422);
            foreach(['assignmentId','ownerAccountId','mediaId'] as $key)C::uuid($c,$key);
            foreach(['policyHash','mediaContractHash'] as $key)
                abort_unless(is_string($c[$key])&&preg_match('/^[a-f0-9]{64}$/D',$c[$key])===1,422);
            if($edit){
                C::uuid($c,'sourceMediaId');
                abort_unless($c['mediaId']!==$c['sourceMediaId']&&$c['mediaType']==='photo',422);
            }
        }else C::mediaCapture($c,$actor->id,$assignmentId);
        abort_unless($c['ownerAccountId']===$actor->id,403);
        $hash=hash('sha256',$raw['contract']);
        return DB::transaction(function()use($actor,$assignmentId,$c,$raw,$hash,$import,$edit){
            DB::table('identity_accounts')->where('id',$actor->id)->lockForUpdate()->first();
            $a=DB::table('assignment_records_v1')->where('id',$assignmentId)
                ->where('owner_account_id',$actor->id)->lockForUpdate()->first();
            abort_unless($a,404);
            $media=DB::table('media_files_v1')->where('id',$c['mediaId'])
                ->where('account_id',$actor->id)->lockForUpdate()->first();
            abort_unless($media,404);
            $old=DB::table('assignment_owned_media_v1')->where('media_id',$media->id)->first();
            if($old){
                abort_unless($old->assignment_id===$assignmentId
                    &&$old->owner_account_id===$actor->id
                    &&hash_equals($old->capture_hash,$hash)
                    &&hash_equals($old->media_contract_hash,$media->contract_hash),409);
                return $this->sync->json(['mediaId'=>$media->id,'assignmentId'=>$assignmentId,'unchanged'=>true]);
            }
            $now=PhotoSync::nowMs();
            abort_unless($a->state==='active'&&R::filesOpen($a,$now)&&S::permits($a,$now)
                &&($edit?(\App\Assignments\AssignmentFileAccess::permitsEdit($a)
                    &&!\App\Assignments\AssignmentFileAccess::permitsReplacement($a))
                    :($import?\App\Assignments\AssignmentGrantScope::permitsImport($a)
                    :(S::permits($a,$c['startedAt'])&&S::permits($a,$c['finishedAt']))))
                &&\App\Assignments\AssignmentGrantScope::permitsMedia($a,$c['mediaType']),409);
            abort_unless($media->state==='active'&&$media->expires_at>$now
                &&$media->media_type===$c['mediaType']
                &&hash_equals($media->contract_hash,$c['mediaContractHash']),409);
            abort_if(DB::table('browser_archive_entries_v1')->where('kind','media')
                ->where('asset_id',$media->id)->whereIn('state',['archived','deleting'])->exists(),409);
            if($edit){
                // A retained derivative is never a new capture/import receipt.
                $source=DB::table('media_files_v1')->where('id',$c['sourceMediaId'])
                    ->where('account_id',$actor->id)->lockForUpdate()->first();
                $scope=DB::table('assignment_owned_media_v1')->where('media_id',$c['sourceMediaId'])
                    ->where('assignment_id',$assignmentId)->where('owner_account_id',$actor->id)->first();
                abort_unless($source&&$scope&&$source->state==='active'
                    &&$source->media_type==='photo'&&$scope->media_type==='photo'
                    &&$source->expires_at>$now&&hash_equals($source->contract_hash,$scope->media_contract_hash),409);
                abort_if(DB::table('browser_archive_entries_v1')->where('kind','media')
                    ->where('asset_id',$source->id)->whereIn('state',['archived','deleting'])->exists(),409);
                abort_if(DB::table('assignment_media_submissions_v1')->where('media_id',$media->id)->exists()
                    ||DB::table('media_recipient_grants_v1')->where('media_id',$media->id)->exists()
                    ||\App\Assignments\AssignmentFileAccess::mediaScopeIds($actor->id,[$media->id])!==[],409);
            }
            $rev=$c['policyRevision'];
            abort_unless(($import||$edit)?$rev===(int)$a->policy_revision:$rev<=(int)$a->policy_revision,409);
            $event=$rev===1?null:DB::table('assignment_policy_events_v1')->where('assignment_id',$assignmentId)
                ->where('to_revision',$rev)->first();
            $policy=$rev===1?$a->contract_json:($event->contract_json??null);
            abort_unless(is_string($policy)&&hash_equals(hash('sha256',$policy),$c['policyHash']),409);
            $p=json_decode($policy,true,32,JSON_THROW_ON_ERROR);
            $v=$p['version']??null;
            abort_unless(in_array($v,[1,2,3,4,5,6,7,8,9,10,11,12],true)
                &&($p['assignmentId']??null)===$assignmentId&&($p['ownerAccountId']??null)===$actor->id
                &&C::allowedMedia($p['allowedMedia']??null,$v>=3,$v>=6)
                &&in_array($c['mediaType'],$p['allowedMedia'],true),409);
            $domain=$rev===1?'pb3.assignment.v1':'pb3.assignment-policy.v'.$v;
            $signature=$rev===1?$a->owner_signature:($event->owner_signature??null);
            abort_unless(is_string($signature)&&P::verify($actor->account_spki,$domain."\n".$policy,$signature),409);
            if(!$import&&!$edit){
                $accepted=$rev===1?(int)(strtotime((string)$a->created_at)*1000):(int)$event->occurred_at_ms;
                $next=DB::table('assignment_policy_events_v1')->where('assignment_id',$assignmentId)
                    ->where('to_revision',$rev+1)->value('occurred_at_ms');
                abort_unless($accepted>0&&$c['startedAt']>=$accepted-120000
                    &&($next===null||$c['finishedAt']<=(int)$next+120000),409);
            }
            DB::table('assignment_owned_media_v1')->insert([
                'media_id'=>$media->id,'assignment_id'=>$assignmentId,'owner_account_id'=>$actor->id,
                'media_type'=>$media->media_type,'media_contract_hash'=>$media->contract_hash,
                'capture_hash'=>$hash,'capture_contract'=>$raw['contract'],'capture_signature'=>$raw['signature'],
                'edited_from_media_id'=>$edit?$c['sourceMediaId']:null,
                'created_at'=>now(),'file_number'=>\App\Assignments\AssignmentFileNumber::allocate($a->id),
            ]);
            return $this->sync->json(['mediaId'=>$media->id,'assignmentId'=>$assignmentId,'unchanged'=>false],201);
        },3);
    }

    /** Owner-authenticated positive replacement receipts for known local IDs.
     * Absence from the paged catalog is never a deletion authorization. */
    public function replacementReceipts(Request $r)
    {
        $this->sync->origin($r);
        [$actor]=$this->sync->actor($r);
        $body=P::exact($r->json()->all(),['mediaIds']);
        $ids=$body['mediaIds'];
        abort_unless(is_array($ids)&&array_is_list($ids)&&count($ids)>0&&count($ids)<=100,422);
        foreach($ids as $id){
            abort_unless(is_string($id),422);
            P::uuid($id);
        }
        abort_unless(count(array_unique($ids))===count($ids),422);
        $rows=DB::table('assignment_owned_replacements_v1 as e')
            ->join('media_tombstones_v1 as t','t.media_id','=','e.source_media_id')
            ->where('e.owner_account_id',$actor->id)->where('t.account_id',$actor->id)
            ->whereIn('e.source_media_id',$ids)->orderBy('e.source_media_id')
            ->get(['e.source_media_id','e.replacement_media_id','e.assignment_id','e.contract_hash',
                'e.contract_json','e.account_signature']);
        return $this->sync->json(['items'=>$rows->map(static fn($e)=>[
            'sourceMediaId'=>$e->source_media_id,'mediaId'=>$e->replacement_media_id,
            'assignmentId'=>$e->assignment_id,'contractHash'=>$e->contract_hash,
            'contract'=>$e->contract_json,'signature'=>$e->account_signature,
            'originalLogicallyDeleted'=>true,
        ])->values()->all()]);
    }

    /** Owner-only, bounded evidence feed for one exact accepted report.
     * No media plaintext, curator private key or new read authorization. */
    public function reportSource(Request $r,string $assignmentId,string $mediaId)
    {
        [$actor]=$this->sync->actor($r);
        $a=$this->assignment($assignmentId);
        $media=DB::table('media_files_v1')->where('id',$mediaId)->where('account_id',$actor->id)->first();
        abort_unless($media&&$a->owner_account_id!==$actor->id,404);
        abort_unless($a->state==='active'&&R::filesOpen($a)&&S::permitsNow($a)
            &&\App\Assignments\AssignmentFileAccess::permitsShare($a),409);
        abort_unless(\App\Assignments\AssignmentGrantScope::requireViewingMember(
            $a->id,$a->owner_account_id,$actor->id)==='contributor',403);
        $curator=$r->query('curatorId');
        abort_unless(is_string($curator),422);P::uuid($curator);
        abort_unless(\App\Assignments\AssignmentGrantScope::requireViewingMember(
            $a->id,$a->owner_account_id,$curator)==='curator',403);
        [$s,$parent]=\App\Assignments\AssignmentCuratorGrant::reportEvidence($a,$media);
        return $this->sync->json([
            'submissionContract'=>$s->contract_json,'submissionSignature'=>$s->contributor_signature,
            'parentContract'=>$parent->contract_json,'parentSignature'=>$parent->account_signature,
        ]);
    }

    public function reviews(Request $r,string $assignmentId,string $submissionId)
    {
        [$actor]=$this->sync->actor($r);
        $a=$this->assignment($assignmentId);
        abort_unless($a->owner_account_id===$actor->id&&R::filesOpen($a),404);
        $s=DB::table('assignment_media_submissions_v1')->where('id',$submissionId)
            ->where('assignment_id',$a->id)->first();
        abort_unless($s,404);
        $after=$r->query('after');
        if($after!==null){abort_unless(is_string($after),422);P::uuid($after);}
        $q=DB::table('assignment_media_reviews_v1 as review')
            ->join('media_recipient_grants_v1 as g','g.id','=','review.grant_id')
            ->join('media_files_v1 as m','m.id','=','g.media_id')
            ->where('review.assignment_id',$a->id)->where('g.assignment_id',$a->id)
            ->where('g.owner_account_id',$s->contributor_account_id)
            ->where(function($q)use($s){
                $q->where(function($original)use($s){$original->where('g.media_id',$s->media_id)->where('g.media_contract_hash',$s->media_contract_hash);})
                    ->orWhere(function($preview)use($s){$preview->where('g.source_media_id',$s->media_id)->where('g.source_contract_hash',$s->media_contract_hash);});
            })
            ->whereColumn('review.reviewer_account_id','g.recipient_account_id');
        if($after!==null)$q->where('g.id','>',$after);
        $rows=$q->orderBy('g.id')->limit(51)->get(['g.*','m.state as media_state',
            'm.media_type as actual_media_type','m.expires_at as media_expires','m.contract_hash as actual_media_hash',
            'review.contract_json as review_contract','review.reviewer_signature as review_signature']);
        $items=[];
        foreach($rows->take(50) as $g){
            if(!in_array(json_decode($g->contract_json,true)['version']??null,[6,7],true))continue;
            try{\App\Media\MediaGrantEffectiveAccess::requireReadable($g);}
            catch(\Symfony\Component\HttpKernel\Exception\HttpExceptionInterface){continue;}
            $items[]=['grantId'=>$g->id,'grantContract'=>$g->contract_json,'grantSignature'=>$g->account_signature,
                'contract'=>$g->review_contract,'signature'=>$g->review_signature];
        }
        return $this->sync->json(['items'=>$items,'nextCursor'=>$rows->count()>50?(string)$rows[49]->id:null]);
    }

    public function index(Request $r,string $assignmentId)
    {
        [$actor]=$this->sync->actor($r);
        $a=$this->assignment($assignmentId);
        abort_unless($a->owner_account_id===$actor->id,404);
        abort_unless(R::filesOpen($a),404);
        $now=PhotoSync::nowMs();
        $after=$r->query('after');
        if($after!==null){
            abort_unless(is_string($after),422);
            P::uuid($after);
        }
        $q=DB::table('assignment_media_submissions_v1 as s')
            ->join('media_files_v1 as m','m.id','=','s.media_id')
            ->join('media_recipient_grants_v1 as g','g.id','=','s.media_grant_id')
            ->where('s.assignment_id',$assignmentId)
            ->whereColumn('m.account_id','s.contributor_account_id')
            ->whereColumn('m.contract_hash','s.media_contract_hash')
            ->whereColumn('g.media_id','s.media_id')
            ->whereColumn('g.owner_account_id','s.contributor_account_id')
            ->where('g.recipient_account_id',$actor->id)
            // Every confirmed assignment receipt requires a currently
            // accepted contributor. Personal v1 grants remain independent,
            // but are no longer advertised as live Fieldwork submissions.
            ->whereExists(function($membership){
                $membership->selectRaw('1')
                    ->from('assignment_invites_v1 as i')
                    ->whereColumn('i.assignment_id','s.assignment_id')
                    ->whereColumn('i.recipient_account_id',
                        's.contributor_account_id')
                    ->where('i.role','contributor')
                    ->where('i.state','accepted')
                    ->whereNotExists(static function($rev){
                        $rev->selectRaw('1')->from('assignment_member_removals_v1 as rm')
                            ->whereColumn('rm.invite_id','i.id');
                    });
            })
            ->where(function($scope){
                // P2 imported JPEG always requires an assignment-scoped
                // recipient E2EE grant, never a personal v1 grant.
                $scope->where('s.media_type','!=','photo')
                    ->orWhereColumn('g.assignment_id','s.assignment_id');
            })
            ->where('m.state','active')->where('m.expires_at','>',$now)
            ->where('g.state','active')->where('g.expires_at','>',$now);
        if($after!==null)$q->where('s.id','>',$after);
        $rows=$q->orderBy('s.id')->limit(51)->get([
            's.id','s.media_id','s.media_grant_id',
            's.media_type','s.contributor_account_id',
            // Return the immutable signed consent evidence, never decrypted
            // file contents. The owner's device verifies it with its peer pin.
            's.contract_json','s.contributor_signature',
            's.media_contract_hash','s.capture_contract_json','s.file_number',
        ]);
        $numbered=\App\Assignments\AssignmentFileNumber::enabled($a);
        $more=$rows->count()>50;
        $items=$rows->take(50)->map(static fn($row)=>[
            'submissionId'=>$row->id,'mediaId'=>$row->media_id,
            'mediaGrantId'=>$row->media_grant_id,
            'mediaType'=>$row->media_type,
            'contributorAccountId'=>$row->contributor_account_id,
            'contract'=>$row->contract_json,
            'signature'=>$row->contributor_signature,
            'mediaContractHash'=>$row->media_contract_hash,
            'capturedInAssignment'=>$row->capture_contract_json!==null,
            ...($numbered&&$row->file_number!==null?['assignmentFileNumber'=>(int)$row->file_number]:[]),
        ])->values()->all();
        return $this->sync->json([
            'items'=>$items,'nextCursor'=>$more&&$items!==[]
                ?end($items)['submissionId']:null,
        ]);
    }
}
