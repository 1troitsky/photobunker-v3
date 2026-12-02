<?php
declare(strict_types=1);

namespace App\Http\Controllers;

use App\Assignments\AssignmentContract as C;
use App\Assignments\AssignmentRetention;
use App\Identity\Protocol as P;
use App\Photo\PhotoSync;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

final class PrivateContentRevisionController extends Controller
{
    public const DOMAIN='pb3.private-content-revision.v1';

    public function __construct(private readonly PhotoSync $sync){}

    public function photo(Request $request,string $id){return $this->respond($request,'photo',$id);}
    public function team(Request $request,string $id){return $this->respond($request,'team',$id);}

    private function subject(string $kind,string $id,object $actor,bool $write):array
    {
        if($kind==='photo'){
            $photo=$this->sync->requirePhoto($id,$actor->id,true);
            $capture=json_decode($photo->contract_json,true)['capture']??null;
            abort_unless(is_array($capture)&&($capture['ownerAccountId']??null)===$actor->id
                &&is_string($capture['assignmentId']??null),403);
            $query=DB::table('assignment_records_v1')->where('id',$capture['assignmentId'])
                ->where('owner_account_id',$actor->id);
            if($write)$query->lockForUpdate();
            $assignment=$query->first();
            abort_unless($assignment&&AssignmentRetention::filesOpen($assignment),403);
            AssignmentRetention::current($assignment);
            if($write){
                \App\Assignments\AssignmentFileAccess::requireEdit($assignment);
                $photo=DB::table('photo_records')->where('id',$id)->lockForUpdate()->first();
                abort_unless($photo&&$photo->state==='active'&&(int)$photo->expires_at>PhotoSync::nowMs()
                    &&$assignment->state==='active',409);
            }
            abort_if(DB::table('browser_archive_entries_v1')->where('kind','photo')
                ->where('asset_id',$id)->whereIn('state',['archived','deleting'])->exists(),404);
            return [$photo->contract_hash,$actor->id,0,$assignment->state==='active'&&\App\Assignments\AssignmentFileAccess::permitsEdit($assignment)];
        }
        $query=DB::table('team_records_v1')->where('id',$id)->where('state','active');
        if($write)$query->lockForUpdate();
        $team=$query->first();
        abort_unless($team,404);
        abort_unless($team->owner_account_id===$actor->id,404);
        if($write)abort_if($team->rotation_required,409);
        return [$team->contract_hash,$team->owner_account_id,(int)$team->key_epoch,!$team->rotation_required];
    }

    /** Called only after the member endpoint has verified the current roster and key epoch. */
    public static function teamMemberRevision(string $id,int $epoch):?array
    {
        $row=DB::table('team_profile_revisions_v1')->where('team_id',$id)->first();
        if(!$row||(json_decode($row->contract_json,true)['epoch']??null)!==$epoch)return null;
        return ['contract'=>$row->contract_json,'signature'=>$row->signature,'hash'=>$row->contract_hash];
    }

    private function envelope(mixed $value):void
    {
        abort_unless(is_array($value),422);
        P::exact($value,['iv','ciphertext']);
        abort_unless(is_string($value['iv'])&&is_string($value['ciphertext']),422);
        P::b64($value['iv'],12);
        $size=strlen(P::b64($value['ciphertext']));
        abort_unless($size>=16&&$size<=24000,422);
    }

    private function respond(Request $request,string $kind,string $id)
    {
        P::uuid($id);
        [$actor]=$this->sync->actor($request);
        $table=$kind==='photo'?'photo_detail_revisions_v1':'team_profile_revisions_v1';
        $column=$kind==='photo'?'photo_id':'team_id';
        if($request->isMethod('GET')){
            [$base,$owner,$epoch,$editable]=$this->subject($kind,$id,$actor,false);
            $row=DB::table($table)->where($column,$id)->first();
            return $this->sync->json([
                'baseHash'=>$base,'ownerId'=>$owner,'epoch'=>$epoch,
                'editable'=>$editable,
                'revision'=>$row?['contract'=>$row->contract_json,'signature'=>$row->signature,'hash'=>$row->contract_hash]:null,
            ]);
        }
        $this->sync->origin($request);
        $input=P::exact($request->json()->all(),['contract','signature']);
        abort_unless(is_string($input['contract'])&&is_string($input['signature']),422);
        $c=C::signed($input['contract'],$input['signature'],$actor->account_spki,self::DOMAIN,
            ['version','kind','id','accountId','baseHash','revision','previousHash','epoch','ownerEnvelope','memberEnvelope'],70000);
        abort_unless($c['version']===1&&$c['kind']===$kind&&$c['id']===$id
            &&$c['accountId']===$actor->id&&is_int($c['revision'])&&$c['revision']>0&&$c['revision']<1000000
            &&is_string($c['baseHash'])&&preg_match('/^[a-f0-9]{64}$/D',$c['baseHash'])
            &&is_string($c['previousHash'])&&preg_match('/^[a-f0-9]{64}$/D',$c['previousHash']),422);
        $this->envelope($c['ownerEnvelope']);
        if($kind==='team')$this->envelope($c['memberEnvelope']);
        else abort_unless($c['memberEnvelope']===null,422);
        $hash=hash('sha256',$input['contract']);
        return DB::transaction(function()use($kind,$id,$actor,$table,$column,$input,$c,$hash){
            DB::table('identity_accounts')->where('id',$actor->id)->lockForUpdate()->first();
            [$base,,$epoch]=$this->subject($kind,$id,$actor,true);
            abort_unless(hash_equals($base,$c['baseHash'])&&$c['epoch']===$epoch,409);
            $row=DB::table($table)->where($column,$id)->first();
            if(!$row||!hash_equals($row->contract_hash,$hash)){
                abort_unless($c['revision']===(int)($row?->revision??0)+1
                    &&hash_equals($row?->contract_hash??str_repeat('0',64),$c['previousHash']),409);
                DB::table($table)->updateOrInsert([$column=>$id],[
                    'revision'=>$c['revision'],'contract_hash'=>$hash,
                    'contract_json'=>$input['contract'],'signature'=>$input['signature'],'updated_at'=>now(),
                ]);
            }
            return $this->sync->json(['hash'=>$hash]);
        },3);
    }
}
