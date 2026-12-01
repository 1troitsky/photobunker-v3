<?php
declare(strict_types=1);

namespace App\Browser;

use App\Assignments\AssignmentFileAccess;
use Illuminate\Support\Facades\DB;

/**
 * Generic Browser archive/deletion is not an assignment replacement workflow.
 * Preserve submitted evidence, directly registered owner media, owner P1
 * captures and their linked P2 revisions until a dedicated signed operation
 * can safely replace them. Existing TTL/account deletion paths are independent.
 */
final class ArchiveProtection
{
    public static function protects(string $accountId,string $kind,string $id):bool
    {
        if($kind==='photo'){
            if(DB::table('assignment_submissions_v1')->where('photo_id',$id)->exists()
                ||DB::table('photo_access_grants')->where('photo_id',$id)->exists())
                return true;
            $raw=DB::table('photo_records')->where('id',$id)
                ->where('account_id',$accountId)->value('contract_json');
            if($raw===null)return false;
            $c=json_decode($raw,true,32,JSON_THROW_ON_ERROR);
            $capture=$c['capture']??null;
            return ($c['version']??null)===2
                &&is_array($capture)
                &&($capture['ownerAccountId']??null)===$accountId
                &&is_string($capture['assignmentId']??null)
                &&DB::table('assignment_records_v1')->where('id',$capture['assignmentId'])
                    ->where('owner_account_id',$accountId)->exists();
        }
        if($kind!=='media')throw new \InvalidArgumentException('browser.archive_invalid_kind');
        // Keep the previous cross-account submission/grant checks unchanged.
        return DB::table('assignment_media_submissions_v1')->where('media_id',$id)->exists()
            ||DB::table('media_recipient_grants_v1')->where(function($q)use($id){
                $q->where('media_id',$id)->orWhere('source_media_id',$id);
            })->exists()
            ||AssignmentFileAccess::mediaScopeIds($accountId,[$id])!==[];
    }
}
