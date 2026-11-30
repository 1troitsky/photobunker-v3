<?php
declare(strict_types=1);

namespace App\PublicCard;

use App\Assignments\AssignmentRetention;
use App\Identity\Protocol as P;
use Illuminate\Support\Facades\DB;

final class PublicationPolicy
{
    public const DOMAIN="pb3.public-card-policy.v1\n";
    public const FIELDS=['authorTeam','addedAt','modifiedAt','gps','description','tags','metadata'];
    private const ZERO='0000000000000000000000000000000000000000000000000000000000000000';

    public function assignment(string $id,string $account):object
    {
        P::uuid($id);
        $row=DB::table('assignment_records_v1')->where('id',$id)
            ->where('owner_account_id',$account)->first();
        abort_unless($row,404);
        return $row;
    }

    public function signed(string $json,string $signature,object $owner,string $kind,string $id):array
    {
        abort_unless(strlen($json)<2500,422);
        try{$c=json_decode($json,true,16,JSON_THROW_ON_ERROR);}
        catch(\JsonException){abort(422);}
        abort_unless(is_array($c),422);
        P::exact($c,['version','kind','subjectId','accountId','revision','previousHash','enabled','fields']);
        abort_unless($c['version']===1&&$c['kind']===$kind&&$c['subjectId']===$id
            &&$c['accountId']===$owner->id&&is_int($c['revision'])&&$c['revision']>0
            &&$c['revision']<2147483647
            &&is_string($c['previousHash'])&&preg_match('/^[a-f0-9]{64}$/D',$c['previousHash'])
            &&is_bool($c['enabled'])&&is_array($c['fields']),422);
        P::exact($c['fields'],self::FIELDS);
        foreach($c['fields'] as $enabled)abort_unless(is_bool($enabled),422);
        abort_unless(json_encode($c,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR)===$json,422);
        abort_unless(P::verify($owner->account_spki,self::DOMAIN.$json,$signature),403);
        return $c;
    }

    public function read(string $kind,string $id,object $owner):?array
    {
        $row=DB::table('public_card_policies_v1')->where('kind',$kind)
            ->where('subject_id',$id)->first();
        if(!$row)return null;
        $c=$this->signed($row->contract_json,$row->signature,$owner,$kind,$id);
        abort_unless($row->account_id===$owner->id&&(int)$row->revision===$c['revision']
            &&hash_equals($row->contract_hash,hash('sha256',$row->contract_json)),409);
        return ['contract'=>$row->contract_json,'signature'=>$row->signature,
            'hash'=>$row->contract_hash,'revision'=>$c['revision'],'enabled'=>$c['enabled'],'fields'=>$c['fields']];
    }

    /** Caller holds the account lock shared with publication and source reservation. */
    public function write(string $kind,string $id,object $owner,string $json,string $signature):array
    {
        $c=$this->signed($json,$signature,$owner,$kind,$id);
        $current=$this->read($kind,$id,$owner);
        $hash=hash('sha256',$json);
        if(($current['hash']??null)===$hash)return ['hash'=>$hash,'revision'=>$c['revision']];
        abort_unless($c['revision']===($current['revision']??0)+1
            &&hash_equals($current['hash']??self::ZERO,$c['previousHash']),409);
        DB::table('public_card_policies_v1')->updateOrInsert(['kind'=>$kind,'subject_id'=>$id],[
            'account_id'=>$owner->id,'revision'=>$c['revision'],'contract_hash'=>$hash,
            'contract_json'=>$json,'signature'=>$signature,
        ]);
        return ['hash'=>$hash,'revision'=>$c['revision']];
    }

    public function forSource(string $kind,object $source,object $owner):array
    {
        $file=$this->read($kind,$source->id,$owner);
        $fileDefaults=array_fill_keys(self::FIELDS,true);
        $defaults=array_replace($fileDefaults,['modifiedAt'=>false,'gps'=>false,'metadata'=>false]);
        $assignment=null;
        $submitted=null;
        $ceiling=null;
        $expiration=(int)$source->expires_at;
        if($kind==='photo'){
            $capture=json_decode($source->contract_json,true)['capture']??null;
            if($capture!==null){
                abort_unless(hash_equals($source->contract_hash,hash('sha256',$source->contract_json))
                    &&is_array($capture)&&is_string($capture['assignmentId']??null),403);
            }
            $submitted=SubmittedPhotoPublication::resolve($source,$owner,$capture);
            if($submitted){
                $assignment=$submitted['assignment'];
                $expiration=min($expiration,$submitted['expiresAt']);
            }elseif($capture!==null){
                $assignment=$this->assignment($capture['assignmentId'],$owner->id);
            }
            if($assignment){
                $retention=AssignmentRetention::current($assignment);
                abort_unless(in_array($assignment->state,['active','finished'],true)
                    &&AssignmentRetention::filesOpen($assignment),403);
                $expiration=min($expiration,$retention['filesAccessUntil']??PHP_INT_MAX,
                    $retention['assignmentAccessUntil']??PHP_INT_MAX);
                $ceiling=$this->read('assignment',$assignment->id,$submitted['owner']??$owner);
            }
        }
        $ceilingEnabled=$assignment===null||($ceiling['enabled']??false);
        $ceilingFields=$ceilingEnabled?($ceiling['fields']??$fileDefaults):array_fill_keys(self::FIELDS,false);
        $details=$assignment?DB::table('photo_detail_revisions_v1')->where('photo_id',$source->id)->first():null;
        $fields=[];
        foreach(self::FIELDS as $field)
            $fields[$field]=$ceilingFields[$field]&&($file['fields'][$field]??$defaults[$field]);
        return [
            'expiresAt'=>$expiration,
            'assignmentId'=>$assignment?->id,
            'submittedPhoto'=>$submitted!==null,
            'assignmentReady'=>!$assignment||$ceiling!==null,
            'ceilingEnabled'=>$ceilingEnabled,
            'ceilingFields'=>$ceilingFields,
            'filePolicy'=>$file,
            'fileDefaults'=>$defaults,
            'enabled'=>$ceilingEnabled&&($file['enabled']??true),
            'fields'=>$fields,
            'hash'=>hash('sha256',($ceiling['hash']??self::ZERO).($file['hash']??self::ZERO).($details?->contract_hash??'').($submitted['binding']??'')),
            'modifiedAt'=>$details?\Carbon\CarbonImmutable::parse($details->updated_at)->getTimestampMs():null,
        ];
    }
}
