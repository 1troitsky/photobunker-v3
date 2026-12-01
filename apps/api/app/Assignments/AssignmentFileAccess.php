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
            ||($v===9&&($p['allowEdit']??null)===true);
    }

    public static function requireEdit(object $assignment):void
    {
        abort_unless($assignment->state==='active'
            &&AssignmentRetention::filesOpen($assignment)
            &&self::permitsEdit($assignment),409,'assignment.edit_disabled');
    }

    /** The mutation already authenticated and locked the owned media rows.
     * Check every known assignment scope, including prior revision roots.
     * No other account's independent originals or unrelated grants change. */
    public static function requireMediaEdit(string $accountId,array $mediaIds):void
    {
        $owned=DB::table('assignment_owned_media_v1')
            ->where('owner_account_id',$accountId)->whereIn('media_id',$mediaIds)
            ->pluck('assignment_id')->all();
        $submitted=DB::table('assignment_media_submissions_v1')
            ->where('contributor_account_id',$accountId)->whereIn('media_id',$mediaIds)
            ->pluck('assignment_id')->all();
        $ids=array_values(array_unique(array_merge($owned,$submitted)));
        if(!$ids)return;
        $assignments=DB::table('assignment_records_v1')->whereIn('id',$ids)
            ->orderBy('id')->lockForUpdate()->get();
        abort_unless($assignments->count()===count($ids),409);
        foreach($assignments as $a)self::requireEdit($a);
    }
}
