<?php
declare(strict_types=1);

namespace App\Assignments;

use App\Photo\PhotoSync;
use Illuminate\Support\Facades\DB;

/**
 * Explicit owner-to-accepted-contributor still-image preview grant.
 * An independent encrypted derivative is the only readable asset. No
 * original DEK, original manifest, public access or submission permission.
 * Pixel dimensions are checked by clients, never claimed as server attestation.
 */
final class AssignmentPreviewGrant
{
    public const MAX_PREVIEW_BYTES=65536;

    public static function requireEligible(array $grant,object $preview,object $source,bool $creating):void
    {
        $now=PhotoSync::nowMs();
        $status=$creating?409:410;
        $query=DB::table('assignment_records_v1')->where('id',$grant['assignmentId']);
        if($creating)$query->lockForUpdate();
        $a=$query->first();
        abort_unless($a&&$a->owner_account_id===$grant['ownerAccountId']
            &&AssignmentFileAccess::viewMode($a)!=='none'
            &&AssignmentRetention::filesOpen($a,$now)
            &&(!$creating||($a->state==='active'&&AssignmentSchedule::permitsNow($a))),$status);
        if($creating)abort_unless(AssignmentFileAccess::permitsShare($a),409,'assignment.share_disabled');
        AssignmentGrantScope::requireViewingMember($a->id,$a->owner_account_id,$grant['recipientAccountId']);
        foreach([$a->files_access_until,$a->assignment_access_until] as $cutoff)
            abort_unless($cutoff===null||$grant['expiresAt']<=(int)$cutoff,$status);
        abort_unless($source->account_id===$a->owner_account_id
            &&$preview->account_id===$a->owner_account_id
            &&$source->id!==$preview->id
            &&$preview->media_type==='photo'&&in_array($source->media_type,['photo','video','audio'],true)
            &&$preview->state==='active'&&$source->state==='active'
            &&(int)$preview->plain_bytes>0&&(int)$preview->plain_bytes<=self::MAX_PREVIEW_BYTES
            &&$grant['expiresAt']<=(int)$source->expires_at
            &&$grant['expiresAt']<=(int)$preview->expires_at
            &&(int)$preview->expires_at<=(int)$source->expires_at
            &&hash_equals($source->contract_hash,$grant['sourceContractHash'])
            &&hash_equals($preview->contract_hash,$grant['mediaContractHash']),$status);
        // A newly created derivative may not outlive an already signed
        // assignment cutoff. Later shortened cutoffs still deny grant reads.
        if($creating)foreach([$a->files_access_until,$a->assignment_access_until] as $cutoff)
            abort_unless($cutoff===null||(int)$preview->expires_at<=(int)$cutoff,$status);
        $binding=DB::table('assignment_owned_media_v1')->where('media_id',$source->id)
            ->where('assignment_id',$a->id)->where('owner_account_id',$a->owner_account_id)->first();
        abort_unless($binding&&hash_equals($binding->media_contract_hash,$source->contract_hash),$status);
        // A preview must not actually be a second assignment original or an
        // accepted revision of one. Never allow a grant to reinterpret its DEK.
        abort_if(AssignmentFileAccess::mediaScopeIds($a->owner_account_id,[$preview->id])!==[]
            ||DB::table('safe_assignment_editorial_links_v1')->where('safe_media_id',$preview->id)->exists(),$status);
    }
}
