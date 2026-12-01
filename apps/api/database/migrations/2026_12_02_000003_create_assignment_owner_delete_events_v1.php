<?php
declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up():void
    {
        Schema::create('assignment_owner_delete_events_v1',static function(Blueprint $t):void{
            $t->uuid('media_id')->primary();
            $t->uuid('assignment_id')->index();
            $t->uuid('owner_account_id')->index();
            $t->char('media_contract_hash',64);
            $t->char('retention_hash',64);
            $t->string('result',32);
            $t->timestampTz('created_at');
        });
    }
    public function down():void
    {
        if(DB::table('assignment_owner_delete_events_v1')->exists())
            throw new \RuntimeException('pb3.owner_retention_deletion.rollback_forbidden');
        Schema::dropIfExists('assignment_owner_delete_events_v1');
    }
};
