<?php
declare(strict_types=1);

namespace App\Assignments;

use App\Photo\PhotoSync;
use Illuminate\Support\Facades\DB;

/** Owner-to-member original access; not contributor submission authority. */
final class AssignmentMemberMediaGrant
{
    public static function requireEligible(array $grant,object $media,bool $creating):void
    {
        $status=$creating?409:410;
        $q=DB::table('assignment_records_v1')->where('id',$grant['assignmentId']);
        if($creating)$q->lockForUpdate();
        $a=$q->first();
        abort_unless($a&&$a->owner_account_id===$grant['ownerAccountId']
            &&$media->account_id===$a->owner_account_id
            &&AssignmentFileAccess::viewMode($a)==='full'
            &&AssignmentRetention::filesOpen($a)
            &&(!$creating||($a->state==='active'&&AssignmentSchedule::permitsNow($a))),$status);
        if($creating)abort_unless(AssignmentFileAccess::permitsShare($a),409,'assignment.share_disabled');
        AssignmentGrantScope::requireViewingMember($a->id,$a->owner_account_id,$grant['recipientAccountId']);
        foreach([$a->files_access_until,$a->assignment_access_until] as $cutoff)
            abort_unless($cutoff===null||$grant['expiresAt']<=(int)$cutoff,$status);
        abort_unless($media->state==='active'&&(int)$media->expires_at>PhotoSync::nowMs()
            &&$grant['expiresAt']<=(int)$media->expires_at
            &&hash_equals($media->contract_hash,$grant['mediaContractHash']),$status);
        $binding=DB::table('assignment_owned_media_v1')->where('media_id',$media->id)
            ->where('assignment_id',$a->id)->where('owner_account_id',$a->owner_account_id)->first();
        abort_unless($binding&&hash_equals($binding->media_contract_hash,$media->contract_hash),$status);
    }

    /** Block NEW unscoped grants on known restricted assignment assets.
     * Existing independent personal grants remain independent. */
    public static function requireUnscopedCreation(string $accountId,array $mediaIds):void
    {
        $ids=AssignmentFileAccess::mediaScopeIds($accountId,$mediaIds);
        if(!$ids)return;
        $rows=DB::table('assignment_records_v1')->whereIn('id',$ids)
            ->orderBy('id')->lockForUpdate()->get();
        abort_unless($rows->count()===count($ids),409);
        foreach($rows as $a)abort_unless(AssignmentFileAccess::viewMode($a)==='full'
            &&AssignmentFileAccess::permitsShare($a),
            409,'assignment.view_restricted');
    }
}
