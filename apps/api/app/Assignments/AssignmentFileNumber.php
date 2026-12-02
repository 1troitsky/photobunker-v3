<?php
declare(strict_types=1);

namespace App\Assignments;

use App\Photo\PhotoSync;
use Illuminate\Support\Facades\DB;

/** Stable assignment filename aliases. No rewriting encrypted originals. */
final class AssignmentFileNumber
{
    public static function allocate(string $assignmentId):int
    {
        $a=DB::table('assignment_records_v1')->where('id',$assignmentId)
            ->lockForUpdate()->first(['last_file_number']);
        abort_unless($a,404);
        $next=(int)$a->last_file_number+1;
        abort_unless($next>0&&$next<=9007199254740991,409);
        DB::table('assignment_records_v1')->where('id',$assignmentId)
            ->update(['last_file_number'=>$next]);
        return $next;
    }

    public static function enabled(object $assignment):bool
    {
        $p=json_decode($assignment->latest_policy_contract??$assignment->contract_json,true,32,JSON_THROW_ON_ERROR);
        return in_array($p['version']??null,[8,9,10,11,12],true)&&($p['numberFiles']??null)===true;
    }

    /** Projection for already authenticated own ciphertext pages. No new ACL. */
    public static function forAssets(string $kind,string $account,array $ids):array
    {
        if(!$ids)return [];
        $bindings=[];
        if($kind==='photo'){
            foreach(DB::table('photo_records')->where('account_id',$account)
                ->whereIn('id',$ids)->whereNotNull('file_number')
                ->get(['id','contract_json','file_number']) as $row){
                $p=json_decode($row->contract_json,true,32,JSON_THROW_ON_ERROR);
                $c=$p['capture']??null;
                if(($p['version']??null)===2&&($c['ownerAccountId']??null)===$account
                    &&is_string($c['assignmentId']??null))
                    $bindings[$row->id]=['assignmentId'=>$c['assignmentId'],'number'=>(int)$row->file_number,'owner'=>true];
            }
        }else{
            foreach(DB::table('assignment_owned_media_v1')->where('owner_account_id',$account)
                ->whereIn('media_id',$ids)->whereNotNull('file_number')
                ->get(['media_id','assignment_id','file_number']) as $row)
                $bindings[$row->media_id]=['assignmentId'=>$row->assignment_id,'number'=>(int)$row->file_number,'owner'=>true];
        }
        $column=$kind==='photo'?'photo_id':'media_id';
        $table=$kind==='photo'?'assignment_submissions_v1':'assignment_media_submissions_v1';
        foreach(DB::table($table)->where('contributor_account_id',$account)
            ->whereIn($column,$ids)->whereNotNull('file_number')
            ->get([$column,'assignment_id','file_number']) as $row)
            $bindings[$row->$column]=['assignmentId'=>$row->assignment_id,'number'=>(int)$row->file_number,'owner'=>false];
        if(!$bindings)return [];
        $assignments=DB::table('assignment_records_v1')->whereIn('id',array_unique(array_column($bindings,'assignmentId')))
            ->get()->keyBy('id');
        $accepted=DB::table('assignment_invites_v1 as i')
            ->whereIn('i.assignment_id',$assignments->keys()->all())
            ->where('i.recipient_account_id',$account)->where('i.role','contributor')->where('i.state','accepted')
            ->whereNotExists(static function($q){
                $q->selectRaw('1')->from('assignment_member_removals_v1 as r')->whereColumn('r.invite_id','i.id');
            })->pluck('i.assignment_id')->all();
        $out=[];
        foreach($bindings as $id=>$b){
            $a=$assignments->get($b['assignmentId']);
            if(!$a||!AssignmentRetention::filesOpen($a,PhotoSync::nowMs())
                ||($b['owner']?$a->owner_account_id!==$account:!in_array($a->id,$accepted,true)))continue;
            // Assignment folder membership is independent of filename policy.
            $out[$id]=['assignmentId'=>$a->id,
                ...(self::enabled($a)?['assignmentFileNumber'=>$b['number']]:[])];
        }
        return $out;
    }
}
