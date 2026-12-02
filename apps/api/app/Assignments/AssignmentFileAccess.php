<?php
declare(strict_types=1);

namespace App\Assignments;

use Illuminate\Support\Facades\DB;

/** Assignment-scoped editing controls, not DRM over independently owned bytes. */
final class AssignmentFileAccess
{
    /** Authenticate the exact current signed policy before authorizing a
     * destructive or version-link operation. A cached DB column alone is
     * not authority. Legacy v1 root contracts remain supported. */
    private static function authenticatedPolicy(object $assignment):?array
    {
        $raw=$assignment->latest_policy_contract??$assignment->contract_json;
        try{$p=json_decode($raw,true,32,JSON_THROW_ON_ERROR);}
        catch(\Throwable){return null;}
        if(!is_array($p)||!in_array($p['version']??null,[1,2,3,4,5,6,7,8,9,10,11,12],true)
            ||($p['assignmentId']??null)!==$assignment->id
            ||($p['ownerAccountId']??null)!==$assignment->owner_account_id)return null;
        $key=DB::table('identity_accounts')->where('id',$assignment->owner_account_id)
            ->where('status','ready')->value('account_spki');
        if(!is_string($key))return null;
        if($assignment->latest_policy_contract===null){
            if((int)$assignment->policy_revision!==1||($p['version']??null)!==1
                ||($p['policyRevision']??null)!==1)return null;
            $domain="pb3.assignment.v1\n";$signature=$assignment->owner_signature;
        }else{
            if(($p['toPolicyRevision']??null)!==(int)$assignment->policy_revision
                ||!hash_equals(hash('sha256',$assignment->contract_json),(string)($p['rootPolicyHash']??'')))return null;
            $domain="pb3.assignment-policy.v".$p['version']."\n";$signature=$assignment->latest_policy_signature;
        }
        return is_string($signature)&&\App\Identity\Protocol::verify($key,$domain.$raw,$signature)?$p:null;
    }

    public static function permitsEdit(object $assignment):bool
    {
        $p=self::authenticatedPolicy($assignment);
        if($p===null)return false;
        $v=$p['version']??null;
        return in_array($v,[1,2,3,4,5,6,7,8],true)
            ||(in_array($v,[9,10,11,12],true)&&($p['allowEdit']??null)===true);
    }

    public static function permitsReplacement(object $assignment):bool
    {
        $p=self::authenticatedPolicy($assignment);
        return $p!==null&&in_array($p['version']??null,[10,11,12],true)&&($p['replaceOriginal']??null)===true
            &&self::permitsEdit($assignment)&&in_array('photo',$p['allowedMedia']??[],true);
    }

    /** Member-facing viewing ceiling; own files and incoming submissions
     * are separate. Unknown contracts deny. */
    public static function viewMode(object $assignment):string
    {
        $raw=$assignment->latest_policy_contract??$assignment->contract_json;
        try{$p=json_decode($raw,true,32,JSON_THROW_ON_ERROR);}
        catch(\Throwable){return 'none';}
        $v=$p['version']??null;
        if(!in_array($v,[1,2,3,4,5,6,7,8,9,10,11,12],true))return 'none';
        if($v>=11){
            $spki=DB::table('identity_accounts')->where('id',$assignment->owner_account_id)
                ->where('status','ready')->value('account_spki');
            if(!is_string($spki)||($p['assignmentId']??null)!==$assignment->id
                ||($p['ownerAccountId']??null)!==$assignment->owner_account_id
                ||($p['toPolicyRevision']??null)!==(int)$assignment->policy_revision
                ||!hash_equals(hash('sha256',$assignment->contract_json),(string)($p['rootPolicyHash']??''))
                ||!\App\Identity\Protocol::verify($spki,"pb3.assignment-policy.v".$v."\n".$raw,$assignment->latest_policy_signature))
                return 'none';
            return in_array($p['viewMode']??null,['none','preview','full'],true)?$p['viewMode']:'none';
        }
        return 'full';
    }

    /** New discretionary sharing only. Submission grants are a separate
     * mandatory workflow; already issued independent grants are not recalled. */
    public static function permitsShare(object $assignment):bool
    {
        try{$p=json_decode($assignment->latest_policy_contract??$assignment->contract_json,true,32,JSON_THROW_ON_ERROR);}
        catch(\Throwable){return false;}
        $v=$p['version']??null;
        if(in_array($v,[1,2,3,4,5,6,7,8,9,10,11],true))return true;
        return $v===12&&($p['allowShare']??null)===true
            &&self::viewMode($assignment)!=='none';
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

    /** Legacy P1 photos that have an accepted assignment association
     * must not bypass the discretionary sharing ceiling via personal v1.
     * Existing independent grants are not recalled. No plaintext inspection. */
    public static function requireUnscopedPhotoSharing(object $photo):void
    {
        $submitted=DB::table('assignment_submissions_v1')->where('contributor_account_id',$photo->account_id)
            ->where('photo_id',$photo->id)->pluck('assignment_id')->all();
        $scoped=DB::table('photo_access_grants')->where('owner_account_id',$photo->account_id)
            ->where('photo_id',$photo->id)->whereNotNull('assignment_id')->pluck('assignment_id')->all();
        // A recorded assignment capture is already scoped before its first submission or grant.
        $upload=json_decode($photo->contract_json,true,32,JSON_THROW_ON_ERROR);
        if(($upload['version']??null)===2){
            $assignmentId=$upload['capture']['assignmentId']??null;
            abort_unless(is_string($assignmentId),409,'assignment.invalid_capture');
            $scoped[]=$assignmentId;
        }
        $ids=array_values(array_unique(array_merge($submitted,$scoped)));
        if(!$ids)return;
        $rows=DB::table('assignment_records_v1')->whereIn('id',$ids)->orderBy('id')->lockForUpdate()->get();
        abort_unless($rows->count()===count($ids),409);
        foreach($rows as $a)abort_unless(self::viewMode($a)==='full'&&self::permitsShare($a),409,'assignment.view_restricted');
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
        foreach($assignments as $a){
            self::requireEdit($a);
            if($a->owner_account_id!==$accountId){
                // A previously submitted file retains its assignment
                // restrictions after a role change. It does not retain
                // contributor mutation authority.
                try{$role=AssignmentGrantScope::requireViewingMember($a->id,$a->owner_account_id,$accountId);}
                catch(\Symfony\Component\HttpKernel\Exception\HttpExceptionInterface){abort(409,'assignment.edit_disabled');}
                abort_unless($role==='contributor',409,'assignment.edit_disabled');
            }
        }
    }
}
