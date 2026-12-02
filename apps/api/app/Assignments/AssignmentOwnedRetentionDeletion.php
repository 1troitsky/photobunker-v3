<?php
declare(strict_types=1);

namespace App\Assignments;

use App\Identity\Protocol as P;
use App\Media\MediaLifecycle;
use App\Photo\PhotoSync;
use Illuminate\Support\Facades\DB;

/** An independent, opt-in destruction lane; never delegates deletion of
 * contributor assets. Only exact signed owner bindings can be marked.
 * The ordinary media GC remains responsible for verifying physical absence. */
final class AssignmentOwnedRetentionDeletion
{
    public function __construct(private readonly MediaLifecycle $media){}
    public static function enabled():bool
    {
        return config('assignment_retention.enabled',false)
            &&config('assignment_retention.owner_delete_enabled',false)
            &&config('media_sync.cleanup_enabled',false);
    }

    public function dueIds(int $batch):array
    {
        return DB::table('assignment_owned_media_v1 as b')
            ->join('assignment_records_v1 as a','a.id','=','b.assignment_id')
            ->join('media_files_v1 as m','m.id','=','b.media_id')
            ->whereColumn('b.owner_account_id','a.owner_account_id')
            ->whereColumn('m.account_id','a.owner_account_id')
            ->where('m.state','active')
            ->where('a.assignment_access_until','<=',PhotoSync::nowMs())
            ->where('a.latest_retention_contract','like','%"deleteOriginals":true%')
            ->whereNotIn('b.media_id',DB::table('assignment_owner_delete_events_v1')->select('media_id'))
            ->orderBy('b.media_id')->limit(max(1,min(500,$batch)))->pluck('b.media_id')->all();
    }

    public function mark(string $id):string
    {
        abort_unless(self::enabled(),503);
        return DB::transaction(function()use($id){
            $hint=DB::table('assignment_owned_media_v1')->where('media_id',$id)->first();
            if(!$hint)return 'absent';
            $owner=DB::table('identity_accounts')->where('id',$hint->owner_account_id)->lockForUpdate()->first();
            $a=DB::table('assignment_records_v1')->where('id',$hint->assignment_id)->lockForUpdate()->first();
            $m=DB::table('media_files_v1')->where('id',$id)->lockForUpdate()->first();
            $b=DB::table('assignment_owned_media_v1')->where('media_id',$id)->lockForUpdate()->first();
            if(!$owner||!$a||!$m||!$b||$owner->status!=='ready'||$m->state!=='active'
                ||$a->owner_account_id!==$owner->id||$m->account_id!==$owner->id
                ||$b->owner_account_id!==$owner->id||$b->assignment_id!==$a->id
                ||DB::table('assignment_owner_delete_events_v1')->where('media_id',$id)->exists())return 'absent';
            $raw=$a->latest_retention_contract;
            $r=is_string($raw)?json_decode($raw,true):null;
            if(($r['version']??null)!==2||($r['deleteOriginals']??null)!==true
                ||($r['assignmentId']??null)!==$a->id||($r['ownerAccountId']??null)!==$owner->id
                ||($r['toRetentionRevision']??null)!==(int)$a->retention_revision
                ||($r['assignmentAccessUntil']??null)!==(int)$a->assignment_access_until
                ||!is_int($r['assignmentAccessUntil'])||$r['assignmentAccessUntil']>PhotoSync::nowMs()
                ||!hash_equals(hash('sha256',$a->contract_json),(string)($r['rootPolicyHash']??''))
                ||!is_string($a->latest_retention_signature)
                ||!P::verify($owner->account_spki,"pb3.assignment-retention.v2\n".$raw,$a->latest_retention_signature))
                return 'unauthenticated';
            AssignmentRetention::validate($r,$owner->id,$a->id);
            AssignmentRetention::current($a);
            // Verify the entire bounded append-only history. A DB projection
            // rolled back to an older signed delete intent must not erase data
            // after the owner has cancelled it in a later signed revision.
            if(!P::verify($owner->account_spki,"pb3.assignment.v1\n".$a->contract_json,$a->owner_signature))
                return 'unauthenticated';
            $revision=(int)$a->retention_revision;
            if($revision<2||$revision>1001)return 'unauthenticated';
            $events=DB::table('assignment_retention_events_v1')->where('assignment_id',$a->id)
                ->orderBy('to_revision')->limit(1001)->get();
            if($events->count()!==$revision-1)return 'unauthenticated';
            $previous=hash('sha256',$a->contract_json);
            foreach($events as $index=>$event){
                $body=json_decode($event->contract_json,true);
                $version=$body['version']??null;
                $hash=hash('sha256',$event->contract_json);
                if(!in_array($version,[1,2],true)
                    ||($body['assignmentId']??null)!==$a->id||($body['ownerAccountId']??null)!==$owner->id
                    ||($body['rootPolicyHash']??null)!==hash('sha256',$a->contract_json)
                    ||($body['previousRetentionHash']??null)!==$previous
                    ||($body['fromRetentionRevision']??null)!==$index+1
                    ||($body['toRetentionRevision']??null)!==$index+2
                    ||(int)$event->from_revision!==$index+1||(int)$event->to_revision!==$index+2
                    ||!hash_equals($event->contract_hash,$hash)
                    ||!P::verify($owner->account_spki,"pb3.assignment-retention.v".$version."\n".$event->contract_json,$event->owner_signature))
                    return 'unauthenticated';
                AssignmentRetention::validate($body,$owner->id,$a->id);
                $previous=$hash;
            }
            $last=$events->last();
            if(!$last||$last->contract_json!==$raw||$last->owner_signature!==$a->latest_retention_signature)
                return 'unauthenticated';
            $proof=json_decode($b->capture_contract,true);
            $domain=match($proof['source']??null){
                'import'=>'pb3.assignment-owned-import.v1',
                'edit'=>'pb3.assignment-owned-edit.v1',
                'replace'=>'pb3.assignment-owned-replace.v1',
                null=>'pb3.assignment-media-capture.v1',
                default=>null,
            };
            if(!$domain||($proof['version']??null)!==1||($proof['assignmentId']??null)!==$a->id
                ||($proof['ownerAccountId']??null)!==$owner->id||($proof['mediaId']??null)!==$id
                ||($proof['mediaContractHash']??null)!==$m->contract_hash
                ||$b->media_contract_hash!==$m->contract_hash||($proof['mediaType']??null)!==$m->media_type
                ||!hash_equals($b->capture_hash,hash('sha256',$b->capture_contract))
                ||!P::verify($owner->account_spki,$domain."\n".$b->capture_contract,$b->capture_signature))
                return 'unauthenticated';
            $result='marked';
            try{
                if(AssignmentFileAccess::mediaScopeIds($owner->id,[$id])!==[$a->id])
                    abort(409,'assignment.multiple_scopes');
                AssignmentOwnedReplacement::requireUnshared([$id]);
            }catch(\Symfony\Component\HttpKernel\Exception\HttpExceptionInterface $e){
                if($e->getStatusCode()!==409)throw $e;
                $result='preserved_dependencies';
            }
            if($result==='marked')$this->media->mark($id);
            DB::table('assignment_owner_delete_events_v1')->insert([
                'media_id'=>$id,'assignment_id'=>$a->id,'owner_account_id'=>$owner->id,
                'media_contract_hash'=>$m->contract_hash,'retention_hash'=>hash('sha256',$raw),
                'result'=>$result,'created_at'=>now(),
            ]);
            return $result;
        },3);
    }
}
