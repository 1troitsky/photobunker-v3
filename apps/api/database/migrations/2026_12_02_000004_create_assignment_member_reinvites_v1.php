<?php
declare(strict_types=1);
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up():void
    {
        Schema::table('assignment_invites_v1',static function(Blueprint $t):void{
            $t->dropUnique('assignment_unique_recipient');
        });
        DB::statement("CREATE UNIQUE INDEX assignment_live_recipient ON assignment_invites_v1 (assignment_id,recipient_account_id) WHERE state <> 'removed'");
        Schema::create('assignment_member_reinvites_v1',static function(Blueprint $t):void{
            $t->uuid('operation_id')->primary();
            $t->foreignUuid('previous_invite_id')->unique()->constrained('assignment_invites_v1')->restrictOnDelete();
            $t->foreignUuid('new_invite_id')->unique()->constrained('assignment_invites_v1')->restrictOnDelete();
            $t->uuid('assignment_id');$t->uuid('recipient_account_id');$t->unsignedInteger('epoch');
            $t->char('contract_hash',64);$t->longText('contract_json');$t->text('owner_signature');$t->timestampTz('created_at');
            $t->unique(['assignment_id','recipient_account_id','epoch'],'assignment_reinvite_epoch');
        });
    }
    public function down():void
    {
        if(DB::table('assignment_member_reinvites_v1')->exists())throw new \RuntimeException('pb3.reinvite.rollback_forbidden');
        Schema::dropIfExists('assignment_member_reinvites_v1');
        DB::statement('DROP INDEX assignment_live_recipient');
        Schema::table('assignment_invites_v1',static function(Blueprint $t):void{
            $t->unique(['assignment_id','recipient_account_id'],'assignment_unique_recipient');
        });
    }
};
