<?php
declare(strict_types=1);

namespace App\Assignments;

use App\Identity\Protocol as P;
use App\Media\MediaLifecycle;
use App\Photo\PhotoSync;
use Illuminate\Support\Facades\DB;

/**
 * Explicit account-signed replacement of ONE owner-owned P2 photo.
 * A policy permitting edits alone NEVER authorizes destruction. The distinct
 * signature binds both file contracts and the current assignment revision.
 * No contributor originals, grant migration or physical-deletion claim.
 */
final class AssignmentOwnedReplacement
{
    public const DOMAIN='pb3.assignment-owned-replace.v1';

    public function __construct(private readonly MediaLifecycle $lifecycle){}

    public static function enabled():bool
    {
        return config('media_sync.assignment_replacement_enabled',false)
            &&config('media_sync.cleanup_enabled',false);
    }

    public function accept(object $actor,string $assignmentId,array $raw):array
    {
        $c=AssignmentContract::signed($raw['contract'],$raw['signature'],
            $actor->account_spki,self::DOMAIN,[
                'version','assignmentId','ownerAccountId','source',
                'policyRevision','policyHash','mediaId','mediaContractHash',
                'mediaType','sourceMediaId','sourceContractHash',
            ]);
        abort_unless($c['version']===1&&$c['source']==='replace'
            &&$c['assignmentId']===$assignmentId&&$c['mediaType']==='photo'
            &&$c['mediaId']!==$c['sourceMediaId']
            &&is_int($c['policyRevision'])&&$c['policyRevision']>=1&&$c['policyRevision']<=1001,422);
        foreach(['assignmentId','ownerAccountId','mediaId','sourceMediaId'] as $key)
            AssignmentContract::uuid($c,$key);
        foreach(['policyHash','mediaContractHash','sourceContractHash'] as $key)
            abort_unless(is_string($c[$key])&&preg_match('/^[a-f0-9]{64}$/D',$c[$key])===1,422);
        abort_unless($c['ownerAccountId']===$actor->id,403);
        $hash=hash('sha256',$raw['contract']);
        return DB::transaction(function()use($actor,$assignmentId,$raw,$c,$hash){
            $account=DB::table('identity_accounts')->where('id',$actor->id)->lockForUpdate()->first();
            abort_unless($account&&$account->status==='ready',401);
            $a=DB::table('assignment_records_v1')->where('id',$assignmentId)
                ->where('owner_account_id',$actor->id)->lockForUpdate()->first();
            abort_unless($a,404);

            // Replay exact signed bytes even after physical cleanup or a later
            // policy change. It acknowledges a historical commit, not live access.
            $prior=DB::table('assignment_owned_replacements_v1')
                ->where('source_media_id',$c['sourceMediaId'])->first();
            if($prior){
                abort_unless($prior->owner_account_id===$actor->id
                    &&$prior->assignment_id===$assignmentId
                    &&hash_equals($prior->contract_hash,$hash)
                    &&hash_equals($prior->account_signature,$raw['signature']),409);
                return [$this->receipt($prior,true),200];
            }
            abort_unless(self::enabled(),409,'assignment.replacement_disabled');
            $now=PhotoSync::nowMs();
            AssignmentFileAccess::requireEdit($a);
            abort_unless(AssignmentFileAccess::permitsReplacement($a),409,'assignment.replacement_policy_required');
            abort_unless(AssignmentSchedule::permits($a,$now)
                &&AssignmentGrantScope::permitsMedia($a,'photo'),409);
            $policy=$a->latest_policy_contract??$a->contract_json;
            $p=json_decode($policy,true,32,JSON_THROW_ON_ERROR);
            $v=$p['version']??null;
            $domain=(int)$a->policy_revision===1?'pb3.assignment.v1':'pb3.assignment-policy.v'.$v;
            $signature=(int)$a->policy_revision===1?$a->owner_signature:$a->latest_policy_signature;
            abort_unless($c['policyRevision']===(int)$a->policy_revision
                &&hash_equals(hash('sha256',$policy),$c['policyHash'])
                &&($p['assignmentId']??null)===$assignmentId
                &&($p['ownerAccountId']??null)===$actor->id
                &&is_string($signature)&&P::verify($account->account_spki,$domain."\n".$policy,$signature),409);

            $files=DB::table('media_files_v1')->where('account_id',$actor->id)
                ->whereIn('id',[$c['sourceMediaId'],$c['mediaId']])
                ->orderBy('id')->lockForUpdate()->get()->keyBy('id');
            $source=$files->get($c['sourceMediaId']);$next=$files->get($c['mediaId']);
            abort_unless($source&&$next,404);
            foreach([$source,$next] as $file)
                abort_unless($file->state==='active'&&$file->media_type==='photo'
                    &&(int)$file->expires_at>$now,409);
            abort_unless(hash_equals($source->contract_hash,$c['sourceContractHash'])
                &&hash_equals($next->contract_hash,$c['mediaContractHash'])
                &&(int)$next->expires_at<=(int)$source->expires_at,409);
            $scope=DB::table('assignment_owned_media_v1')->where('media_id',$source->id)
                ->where('assignment_id',$assignmentId)->where('owner_account_id',$actor->id)
                ->lockForUpdate()->first();
            abort_unless($scope&&$scope->media_type==='photo'
                &&hash_equals($scope->media_contract_hash,$source->contract_hash)
                &&$scope->file_number!==null&&(int)$scope->file_number>0,409);
            abort_if(DB::table('assignment_owned_media_v1')->where('media_id',$next->id)->exists(),409);
            self::requireUnshared([$source->id,$next->id]);
            $this->requireDurableReceipt($next);

            // Transfer the existing progress slot and number. A retained edit
            // that counted zero continues counting zero; an original counts once.
            // The signed source->replacement history is independent of media FKs.
            DB::table('assignment_owned_replacements_v1')->insert([
                'source_media_id'=>$source->id,'replacement_media_id'=>$next->id,
                'assignment_id'=>$assignmentId,'owner_account_id'=>$actor->id,
                'file_number'=>$scope->file_number,'contract_hash'=>$hash,
                'contract_json'=>$raw['contract'],'account_signature'=>$raw['signature'],
                'created_at'=>now(),
            ]);
            DB::table('assignment_owned_media_v1')->where('media_id',$source->id)->delete();
            DB::table('assignment_owned_media_v1')->insert([
                'media_id'=>$next->id,'assignment_id'=>$assignmentId,'owner_account_id'=>$actor->id,
                'media_type'=>'photo','media_contract_hash'=>$next->contract_hash,
                'capture_hash'=>$hash,'capture_contract'=>$raw['contract'],'capture_signature'=>$raw['signature'],
                'edited_from_media_id'=>$scope->edited_from_media_id,
                'created_at'=>now(),'file_number'=>$scope->file_number,
            ]);
            // The existing lifecycle creates a scoped irreversible tombstone
            // inside this same transaction. Physical S3 GC is separately gated.
            $this->lifecycle->mark($source->id);
            $event=DB::table('assignment_owned_replacements_v1')->where('source_media_id',$source->id)->first();
            return [$this->receipt($event,false),201];
        },3);
    }

    public static function requireUnshared(array $ids):void
    {
        // Conservative: even revoked grants / historical links may hold an FK
        // or an independent source commitment. Do not silently invalidate them.
        abort_if(DB::table('assignment_media_submissions_v1')->whereIn('media_id',$ids)->exists()
            ||DB::table('media_recipient_grants_v1')->where(function($q)use($ids){
                $q->whereIn('media_id',$ids)->orWhereIn('source_media_id',$ids);
            })->exists()
            ||DB::table('media_revision_links_v1')->where(function($q)use($ids){
                $q->whereIn('root_media_id',$ids)->orWhereIn('previous_media_id',$ids)->orWhereIn('new_media_id',$ids);
            })->exists()
            ||DB::table('media_file_preview_policies_v1')->where(function($q)use($ids){
                $q->whereIn('source_media_id',$ids)->orWhereIn('safe_media_id',$ids);
            })->exists()
            ||DB::table('safe_assignment_editorial_links_v1')->where(function($q)use($ids){
                $q->whereIn('source_media_id',$ids)->orWhereIn('safe_media_id',$ids);
            })->exists()
            ||DB::table('public_cards_v1')->where('source_kind','media')->whereIn('source_id',$ids)->exists()
            ||DB::table('public_card_policies_v1')->where('kind','media')->whereIn('subject_id',$ids)->exists()
            ||DB::table('browser_archive_entries_v1')->where('kind','media')->whereIn('asset_id',$ids)->exists(),
            409,'assignment.replacement_has_dependencies');
    }

    private function requireDurableReceipt(object $media):void
    {
        $chunks=DB::table('media_chunks_v1')->where('media_id',$media->id)
            ->orderBy('chunk_index')->get();
        abort_unless($chunks->count()>=2&&$chunks->every(fn($x)=>$x->state==='active'),409);
        $receipt=[
            'mediaId'=>$media->id,'operationId'=>$media->operation_id,
            'mediaType'=>$media->media_type,'expiresAt'=>(int)$media->expires_at,
            'chunks'=>$chunks->map(static fn($x)=>[
                'chunkId'=>$x->id,'index'=>(int)$x->chunk_index,'sha256'=>$x->sha256,'bytes'=>(int)$x->bytes,
            ])->all(),
        ];
        $receipt['receiptHash']=hash('sha256',json_encode($receipt,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR));
        abort_unless(is_string($media->receipt)&&json_decode($media->receipt,true,32,JSON_THROW_ON_ERROR)===$receipt,409);
        foreach($chunks as $chunk)
            abort_unless(DB::table('media_chunk_locations_v1')->where('chunk_id',$chunk->id)
                ->where('state','active')->where('sha256',$chunk->sha256)->where('bytes',$chunk->bytes)->exists(),409);
    }

    private function receipt(object $event,bool $unchanged):array
    {
        return ['mediaId'=>$event->replacement_media_id,'assignmentId'=>$event->assignment_id,
            'sourceMediaId'=>$event->source_media_id,'fileNumber'=>(int)$event->file_number,
            'originalLogicallyDeleted'=>true,'contractHash'=>$event->contract_hash,
            'unchanged'=>$unchanged];
    }
}
