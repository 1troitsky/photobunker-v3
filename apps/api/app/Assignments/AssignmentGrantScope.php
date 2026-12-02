<?php
declare(strict_types=1);

namespace App\Assignments;

use App\Photo\PhotoSync;
use App\Identity\Protocol as P;
use Illuminate\Support\Facades\DB;

/**
 * A new v2 recipient E2EE grant can be explicitly and immutably bound to
 * one assignment. It is signed by the MEDIA UPLOADER, not by the Fieldwork
 * owner. The latter can close assignment access but never delete the
 * contributor's originals or revoke unrelated personal v1 shares.
 */
final class AssignmentGrantScope
{
    public static function creation(
        string $assignmentId,string $contributorId,
        string $recipientId,int $grantExpiresAt,string $mediaType
    ):object {
        $assignment=DB::table('assignment_records_v1')
            ->where('id',$assignmentId)->lockForUpdate()->first();
        abort_unless($assignment,404);
        abort_unless($assignment->owner_account_id===$recipientId,403);
        abort_unless($assignment->state==='active'
            &&AssignmentRetention::filesOpen($assignment)
            &&AssignmentSchedule::permitsNow($assignment)
            &&self::permitsMedia($assignment,$mediaType),409);
        $member=DB::table('assignment_invites_v1')
            ->where('assignment_id',$assignmentId)
            ->where('recipient_account_id',$contributorId)
            ->where('role','contributor')
            ->where('state','accepted')
            ->whereNotExists(static function($rev){
                $rev->selectRaw('1')->from('assignment_member_removals_v1 as removed')
                    ->whereColumn('removed.invite_id','assignment_invites_v1.id');
            })->exists();
        abort_unless($member,403);
        foreach([
            $assignment->files_access_until,
            $assignment->assignment_access_until,
        ] as $cutoff){
            abort_unless($cutoff===null
                ||$grantExpiresAt<=(int)$cutoff,422);
        }
        return $assignment;
    }

    /** Only new grants/submissions are gated; prior receipts stay readable. */
    public static function permitsMedia(object $assignment,string $kind):bool
    {
        $raw=$assignment->latest_policy_contract??$assignment->contract_json;
        $policy=json_decode($raw,true,32,JSON_THROW_ON_ERROR);
        $version=$policy['version']??null;
        if(!in_array($version,[1,2,3,4,5,6,7,8,9,10,11,12],true))return false;
        $media=$policy['allowedMedia']??null;
        return AssignmentContract::allowedMedia($media,$version>=3,$version>=6)
            &&in_array($kind,$media,true);
    }

    /** Existing v1-v6 policies retain their signed import-compatible semantics. */
    public static function permitsImport(object $assignment):bool
    {
        $p=json_decode($assignment->latest_policy_contract??$assignment->contract_json,true,32,JSON_THROW_ON_ERROR);
        $v=$p['version']??null;
        return in_array($v,[1,2,3,4,5,6],true)
            ||(in_array($v,[7,8,9,10,11,12],true)&&($p['allowImport']??null)===true);
    }

    /** A legacy photo's accepted immutable upload contract already binds its capture. */
    public static function requirePhotoCapture(object $a,object $photo):void
    {
        if(self::permitsImport($a))return;
        $p=json_decode($photo->contract_json,true,32,JSON_THROW_ON_ERROR);
        $c=$p['capture']??null;
        $revision=$c['policyRevision']??null;
        abort_unless(($p['version']??null)===2&&is_array($c)
            &&($c['assignmentId']??null)===$a->id
            &&($c['ownerAccountId']??null)===$a->owner_account_id
            &&is_int($revision)&&$revision>=1&&$revision<=(int)$a->policy_revision,409);
        $policy=$revision===1?$a->contract_json:DB::table('assignment_policy_events_v1')
            ->where('assignment_id',$a->id)->where('to_revision',$revision)->value('contract_json');
        $historical=is_string($policy)?json_decode($policy,true,32,JSON_THROW_ON_ERROR):null;
        abort_unless(is_string($policy)&&in_array('photo',$historical['allowedMedia']??[],true)
            &&hash_equals(hash('sha256',$policy),(string)($c['policyHash']??'')),409);
    }

    /** Validate the account-signed capture assertion BEFORE recipient DEK delivery.
     * This is not hardware attestation. Independent personal shares are not assignment grants. */
    public static function requireMediaCapture(object $a,object $media,object $actor,array $body):void
    {
        if(self::permitsImport($a))return;
        abort_unless(is_string($body['captureContract']??null)
            &&is_string($body['captureSignature']??null),409);
        $c=AssignmentContract::signed($body['captureContract'],$body['captureSignature'],
            $actor->account_spki,'pb3.assignment-media-capture.v1',[
                'version','assignmentId','ownerAccountId','contributorAccountId',
                'policyRevision','policyHash','mediaId','mediaContractHash','mediaType','startedAt','finishedAt',
            ]);
        AssignmentContract::mediaCapture($c,$actor->id,$a->id);
        $policy=$a->latest_policy_contract??$a->contract_json;
        abort_unless($c['ownerAccountId']===$a->owner_account_id
            &&$c['mediaId']===$media->id&&$c['mediaType']===$media->media_type
            &&$c['policyRevision']===(int)$a->policy_revision
            &&hash_equals(hash('sha256',$policy),$c['policyHash'])
            &&hash_equals($media->contract_hash,$c['mediaContractHash'])
            &&AssignmentSchedule::permits($a,$c['startedAt'])
            &&AssignmentSchedule::permits($a,$c['finishedAt']),409);
        $accepted=DB::table('assignment_policy_events_v1')->where('assignment_id',$a->id)
            ->where('to_revision',$c['policyRevision'])->value('occurred_at_ms');
        abort_unless($accepted!==null&&$c['startedAt']>=(int)$accepted-120000,409);
    }

    /** Return the live invitation ID. A signed removal outranks stale invite state. */
    public static function requireAccepted(
        string $assignmentId,string $ownerAccountId,string $contributorId
    ):string {
        $inviteId = DB::table('assignment_invites_v1 as i')
            ->where('i.assignment_id',$assignmentId)
            ->where('i.owner_account_id',$ownerAccountId)
            ->where('i.recipient_account_id',$contributorId)
            ->where('i.role','contributor')
            ->where('i.state','accepted')
            ->whereNotExists(static function($rev){
                $rev->selectRaw('1')->from('assignment_member_removals_v1 as rm')
                    ->whereColumn('rm.invite_id','i.id');
            })->value('i.id');
        abort_unless(is_string($inviteId),410);
        return $inviteId;
    }

    /** Viewing is not submission authority. Verify the signed invite role
     * before admitting a read-only member to an explicit owner grant. */
    public static function requireViewingMember(string $assignmentId,string $ownerId,string $recipientId):string
    {
        $invite=DB::table('assignment_invites_v1 as i')
            ->where('i.assignment_id',$assignmentId)->where('i.owner_account_id',$ownerId)
            ->where('i.recipient_account_id',$recipientId)->where('i.state','accepted')
            ->whereIn('i.role',['contributor','viewer','curator'])
            ->whereNotExists(static function($rev){
                $rev->selectRaw('1')->from('assignment_member_removals_v1 as rm')
                    ->whereColumn('rm.invite_id','i.id');
            })->first();
        abort_unless($invite,410);
        $spki=DB::table('identity_accounts')->where('id',$ownerId)->where('status','ready')->value('account_spki');
        try{$signed=json_decode($invite->contract_json,true,32,JSON_THROW_ON_ERROR);}
        catch(\Throwable){abort(410);}
        abort_unless(is_string($spki)&&($signed['version']??null)===1
            &&($signed['role']??null)===$invite->role
            &&($signed['inviteId']??null)===$invite->id
            &&($signed['assignmentId']??null)===$assignmentId
            &&($signed['ownerAccountId']??null)===$ownerId
            &&($signed['recipientAccountId']??null)===$recipientId
            &&hash_equals($invite->contract_hash,hash('sha256',$invite->contract_json))
            &&P::verify($spki,"pb3.assignment-invite.v1\n".$invite->contract_json,$invite->owner_signature),410);
        return $invite->role;
    }

    /** Current signed membership evidence for the non-owner grant parties.
     * Must be called under the assignment lock at grant admission. */
    public static function grantMemberships(object $a,string $sender,string $recipient):array
    {
        $ids=array_values(array_unique(array_diff([$sender,$recipient],[$a->owner_account_id])));
        sort($ids,SORT_STRING);
        $items=[];$changed=false;
        foreach($ids as $id){
            self::requireViewingMember($a->id,$a->owner_account_id,$id);
            $i=DB::table('assignment_invites_v1')->where('assignment_id',$a->id)
                ->where('recipient_account_id',$id)->where('state','accepted')
                ->whereNotExists(static function($rev){
                    $rev->selectRaw('1')->from('assignment_member_removals_v1 as rm')
                        ->whereColumn('rm.invite_id','assignment_invites_v1.id');
                })->first();
            abort_unless($i,410);
            $changed=$changed||DB::table('assignment_member_reinvites_v1')->where('new_invite_id',$i->id)->exists()
                ||DB::table('assignment_member_role_events_v1')->where('invite_id',$i->id)->exists();
            $items[]=['accountId'=>$id,'inviteId'=>$i->id,'inviteHash'=>$i->contract_hash,
                'contract'=>$i->contract_json,'signature'=>$i->owner_signature];
        }
        return ['items'=>$items,'changed'=>$changed];
    }

    /** Detached sender-signed proof, generated at explicit grant creation,
     * NOT during retries. Legacy unbound grants only enter unchanged epochs. */
    public static function requireGrantEpoch(array $grant,array $body,object $sender):void
    {
        if(!isset($grant['assignmentId'])) {
            abort_if(isset($body['membershipContract'])||isset($body['membershipSignature']),422);
            return;
        }
        $a=DB::table('assignment_records_v1')->where('id',$grant['assignmentId'])->lockForUpdate()->first();
        abort_unless($a,404);
        $proof=isset($body['membershipContract'])||isset($body['membershipSignature']);
        // Preserve existing v1/v2 legacy fixtures and first-epoch behavior:
        // only fetch signed membership rows when evidence is supplied or a
        // role/reinvite event exists for one of the actual parties.
        $ids=array_values(array_diff([$sender->id,$grant['recipientAccountId']],[$a->owner_account_id]));
        $changed=DB::table('assignment_invites_v1 as i')->where('i.assignment_id',$a->id)
            ->whereIn('i.recipient_account_id',$ids)->where(function($q){
                $q->whereExists(static function($sub){$sub->selectRaw('1')->from('assignment_member_role_events_v1 as e')->whereColumn('e.invite_id','i.id');})
                    ->orWhereExists(static function($sub){$sub->selectRaw('1')->from('assignment_member_reinvites_v1 as e')->whereColumn('e.new_invite_id','i.id');});
            })->exists();
        if(!$proof){abort_if($changed,409,'assignment.grant_epoch_required');return;}
        abort_unless(is_string($body['membershipContract']??null)&&is_string($body['membershipSignature']??null),422);
        $c=AssignmentContract::signed($body['membershipContract'],$body['membershipSignature'],
            $sender->account_spki,'pb3.assignment-grant-membership.v1',[
                'version','assignmentId','grantId','grantHash','ownerAccountId','recipientAccountId','members',
            ]);
        $current=self::grantMemberships($a,$sender->id,$grant['recipientAccountId']);
        $members=array_map(static fn($i)=>['accountId'=>$i['accountId'],'inviteId'=>$i['inviteId'],'inviteHash'=>$i['inviteHash']],$current['items']);
        abort_unless($c['version']===1&&$c['assignmentId']===$a->id
            &&$c['grantId']===$grant['grantId']&&$c['ownerAccountId']===$sender->id
            &&$c['recipientAccountId']===$grant['recipientAccountId']
            &&$c['grantHash']===hash('sha256',$body['contract'])
            &&$c['members']===$members,409,'assignment.grant_epoch_conflict');
    }

    public static function requireReadable(?string $assignmentId):void
    {
        if($assignmentId===null)return; // independent signed v1 grant
        $assignment=DB::table('assignment_records_v1')
            ->where('id',$assignmentId)->first();
        // No fallback to an independent grant if the bound association has
        // disappeared, even if its original E2EE envelope is still readable.
        abort_unless($assignment,410);
        abort_unless(AssignmentRetention::filesOpen(
            $assignment,PhotoSync::nowMs()),410);
    }
}
