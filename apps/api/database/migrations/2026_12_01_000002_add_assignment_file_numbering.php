<?php
declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    private const TABLES=['photo_records','assignment_submissions_v1','assignment_media_submissions_v1','assignment_owned_media_v1'];
    public function up():void
    {
        Schema::table('assignment_records_v1',static function(Blueprint $t):void{
            $t->unsignedBigInteger('last_file_number')->default(0);
        });
        foreach(self::TABLES as $table)Schema::table($table,static function(Blueprint $t):void{
            $t->unsignedBigInteger('file_number')->nullable();
        });
        // Stable backfill for accepted pre-existing files. No original data changes.
        $sqlite=DB::connection()->getDriverName()==='sqlite';
        DB::table('assignment_records_v1')->orderBy('id')->chunkById(100,static function($rows)use($sqlite){
            foreach($rows as $a){
                $photos=DB::table('photo_records')->where('account_id',$a->owner_account_id)
                    ->where('state','active')
                    ->whereRaw($sqlite?"json_extract(contract_json, '$.capture.assignmentId') = ?":"contract_json::jsonb #>> '{capture,assignmentId}' = ?",[$a->id])
                    ->whereRaw($sqlite?"json_extract(contract_json, '$.capture.ownerAccountId') = ?":"contract_json::jsonb #>> '{capture,ownerAccountId}' = ?",[$a->owner_account_id])
                    ->selectRaw("id AS row_id, created_at, 'photo_records' AS source");
                foreach(['assignment_submissions_v1'=>'id','assignment_media_submissions_v1'=>'id','assignment_owned_media_v1'=>'media_id'] as $table=>$id)
                    $photos->unionAll(DB::table($table)->where('assignment_id',$a->id)
                        ->selectRaw("$id AS row_id, created_at, '$table' AS source"));
                $number=0;
                foreach(DB::query()->fromSub($photos,'files')->orderBy('created_at')->orderBy('source')->orderBy('row_id')->cursor() as $row){
                    DB::table($row->source)->where($row->source==='assignment_owned_media_v1'?'media_id':'id',$row->row_id)
                        ->update(['file_number'=>++$number]);
                }
                if($number)DB::table('assignment_records_v1')->where('id',$a->id)->update(['last_file_number'=>$number]);
            }
        });
    }
    public function down():void
    {
        if(DB::table('assignment_records_v1')->where('last_file_number','>',0)->exists())
            throw new \RuntimeException('pb3.assignment_numbering.rollback_forbidden');
        foreach(self::TABLES as $table)Schema::table($table,static function(Blueprint $t):void{$t->dropColumn('file_number');});
        Schema::table('assignment_records_v1',static function(Blueprint $t):void{$t->dropColumn('last_file_number');});
    }
};
