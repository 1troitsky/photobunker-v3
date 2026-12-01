<?php
declare(strict_types=1);
namespace App\Assignments;

use App\Identity\Protocol as P;
use App\Media\MediaGrantEffectiveAccess;
use App\Photo\PhotoSync;
use Illuminate\Support\Facades\DB;

/** Direct contributor-signed original grant for an already accepted P2 report.
 * No owner DEK forwarding and no additional report/progress entry. */
final class AssignmentCuratorGrant
{
    public static function requireEligible(array $grant,object $media,bool $creating,?object $source=null):void
    {
        $status=$creating?409:410;
        $preview=($grant['version']??null)===7;
        abort_unless($preview===($source!==null),$status);
        $asset=$media;
        if($preview){
            abort_unless($source->account_id===$asset->account_id&&$source->id!==$asset->id
                &&in_array($source->media_type,['photo','video','audio'],true)&&$asset->media_type==='photo'
                &&$source->state==='active'&&$asset->state==='active'
                &&(int)$asset->plain_bytes>0&&(int)$asset->plain_bytes<=AssignmentPreviewGrant::MAX_PREVIEW_BYTES
                &&(int)$asset->expires_at<=(int)$source->expires_at
                &&$grant['expiresAt']<=(int)$asset->expires_at
                &&hash_equals($source->contract_hash,$grant['sourceContractHash'])
                &&hash_equals($asset->contract_hash,$grant['mediaContractHash']),$status);
            abort_if(AssignmentFileAccess::mediaScopeIds($asset->account_id,[$asset->id])!==[]
                ||DB::table('safe_assignment_editorial_links_v1')->where('safe_media_id',$asset->id)->exists(),$status);
            $media=$source;
        }
        $q=DB::table('assignment_records_v1')->where('id',$grant['assignmentId']);
        if($creating)$q->lockForUpdate();
        $a=$q->first();
        abort_unless($a&&$a->owner_account_id!==$grant['ownerAccountId']
            &&$a->owner_account_id!==$grant['recipientAccountId']
            &&$media->account_id===$grant['ownerAccountId']
            &&AssignmentRetention::filesOpen($a)&&($preview?AssignmentFileAccess::viewMode($a)!=='none':AssignmentFileAccess::viewMode($a)==='full')
            &&(!$creating||($a->state==='active'&&AssignmentSchedule::permitsNow($a)
                &&AssignmentFileAccess::permitsShare($a))),$status);
        abort_unless(AssignmentGrantScope::requireViewingMember($a->id,$a->owner_account_id,$grant['ownerAccountId'])==='contributor'
            &&AssignmentGrantScope::requireViewingMember($a->id,$a->owner_account_id,$grant['recipientAccountId'])==='curator',$status);
        foreach([$a->files_access_until,$a->assignment_access_until] as $cutoff)
            abort_unless($cutoff===null||($grant['expiresAt']<=(int)$cutoff
                &&(!$preview||!$creating||(int)$asset->expires_at<=(int)$cutoff)),$status);
        [$s,$parent]=self::reportEvidence($a,$media,$status);
        abort_unless(hash_equals($preview?$grant['sourceContractHash']:$grant['mediaContractHash'],$media->contract_hash)
            &&$grant['expiresAt']<=(int)$parent->expires_at,$status);
        if($preview&&$creating)abort_unless((int)$asset->expires_at<=(int)$parent->expires_at,$status);
    }

    /** Shared validation for a recovered contributor and grant admission. */
    public static function reportEvidence(object $a,object $media,int $status=409):array
    {
        $s=DB::table('assignment_media_submissions_v1')->where('assignment_id',$a->id)
            ->where('media_id',$media->id)->where('contributor_account_id',$media->account_id)->first();
        abort_unless($s&&hash_equals($s->media_contract_hash,$media->contract_hash),$status);
        $spki=DB::table('identity_accounts')->where('id',$media->account_id)->where('status','ready')->value('account_spki');
        $signed=json_decode($s->contract_json,true);
        $v=$signed['version']??null;
        abort_unless(in_array($v,[1,2,3,4],true)&&is_string($spki)
            &&($signed['submissionId']??null)===$s->id&&($signed['assignmentId']??null)===$a->id
            &&($signed['contributorAccountId']??null)===$media->account_id
            &&($signed['mediaId']??null)===$media->id&&($signed['mediaGrantId']??null)===$s->media_grant_id
            &&($signed['mediaContractHash']??null)===$media->contract_hash
            &&hash_equals($s->contract_hash,hash('sha256',$s->contract_json))
            &&P::verify($spki,"pb3.assignment-media-submit.v".$v."\n".$s->contract_json,$s->contributor_signature),$status);
        $parent=DB::table('media_recipient_grants_v1 as g')->join('media_files_v1 as m','m.id','=','g.media_id')
            ->where('g.id',$s->media_grant_id)->where('g.media_id',$media->id)
            ->where('g.owner_account_id',$media->account_id)->where('g.recipient_account_id',$a->owner_account_id)
            ->where('g.assignment_id',$a->id)->select('g.*','m.state as media_state','m.media_type as actual_media_type',
                'm.expires_at as media_expires','m.contract_hash as actual_media_hash')->first();
        abort_unless($parent&&(json_decode($parent->contract_json,true)['version']??null)===2,$status);
        MediaGrantEffectiveAccess::requireReadable($parent);
        return [$s,$parent];
    }
}
