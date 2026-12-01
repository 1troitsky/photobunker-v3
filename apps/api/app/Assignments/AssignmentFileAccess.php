<?php
declare(strict_types=1);

namespace App\Assignments;

use Illuminate\Support\Facades\DB;

/** Assignment-scoped editing controls, not DRM over independently owned bytes. */
final class AssignmentFileAccess
{
    public static function permitsEdit(object $assignment):bool
    {
        $p=json_decode($assignment->latest_policy_contract??$assignment->contract_json,true,32,JSON_THROW_ON_ERROR);
        $v=$p['version']??null;
        return in_array($v,[1,2,3,4,5,6,7,8],true)
            ||(in_array($v,[9,10],true)&&($p['allowEdit']??null)===true);
    }

    public static function permitsReplacement(object $assignment):bool
    {
        $p=json_decode($assignment->latest_policy_contract??$assignment->contract_json,true,32,JSON_THROW_ON_ERROR);
        return ($p['version']??null)===10&&($p['replaceOriginal']??null)===true
            &&self::permitsEdit($assignment)&&in_array('photo',$p['allowedMedia']??[],true);
    }

    public static function requireEdit(object $assignment):void
    {
        abort_unless($assignment->state==='active'
            &&AssignmentRetention::filesOpen($assignment)
            &&self::permitsEdit($assignment),409,'assignment.edit_disabled');
    }

    /**
     * Expand only server-accepted, account-signed revision links. An independent
     * copy is not a linked version and does not acquire an assignment scope.
     * Scope inheritance here only restricts mutations; it NEVER grants access.
     */
    public static function mediaScopeIds(string $accountId,array $mediaIds):array
    {
        if(!$mediaIds)return [];
        $roots=DB::table('media_revision_links_v1')->where('account_id',$accountId)
            ->where(static function($q)use($mediaIds){
                $q->whereIn('root_media_id',$mediaIds)->orWhereIn('new_media_id',$mediaIds);
            })->distinct()->pluck('root_media_id')->all();
        if($roots){
            $versions=DB::table('media_revision_links_v1')->where('account_id',$accountId)
                ->whereIn('root_media_id',$roots)->pluck('new_media_id')->all();
            $mediaIds=array_values(array_unique(array_merge($mediaIds,$roots,$versions)));
        }
        $owned=DB::table('assignment_owned_media_v1')
            ->where('owner_account_id',$accountId)->whereIn('media_id',$mediaIds)
            ->pluck('assignment_id')->all();
        $submitted=DB::table('assignment_media_submissions_v1')
            ->where('contributor_account_id',$accountId)->whereIn('media_id',$mediaIds)
            ->pluck('assignment_id')->all();
        return array_values(array_unique(array_merge($owned,$submitted)));
    }

    /** The authenticated mutator holds its account/asset locks; re-check
     * each live assignment's policy before editing a linked version. */
    public static function requireMediaEdit(string $accountId,array $mediaIds):void
    {
        $ids=self::mediaScopeIds($accountId,$mediaIds);
        if(!$ids)return;
        $assignments=DB::table('assignment_records_v1')->whereIn('id',$ids)
            ->orderBy('id')->lockForUpdate()->get();
        abort_unless($assignments->count()===count($ids),409);
        foreach($assignments as $a)self::requireEdit($a);
    }
}
