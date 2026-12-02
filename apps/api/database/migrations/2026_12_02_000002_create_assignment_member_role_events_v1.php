<?php
declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up():void
    {
        Schema::create('assignment_member_role_events_v1',static function(Blueprint $t):void{
            $t->uuid('operation_id')->primary();
            $t->foreignUuid('invite_id')->constrained('assignment_invites_v1')->cascadeOnDelete();
            $t->char('previous_invite_hash',64);
            $t->char('next_invite_hash',64);
            $t->longText('previous_contract');
            $t->text('previous_signature');
            $t->longText('previous_acceptance')->nullable();
            $t->text('previous_acceptance_signature')->nullable();
            $t->char('contract_hash',64);
            $t->longText('contract_json');
            $t->text('owner_signature');
            $t->timestampTz('created_at');
            $t->unique(['invite_id','previous_invite_hash']);
            $t->unique(['invite_id','next_invite_hash']);
        });
    }
    public function down():void
    {
        if(DB::table('assignment_member_role_events_v1')->exists())
            throw new \RuntimeException('pb3.assignment_role_history.rollback_forbidden');
        Schema::dropIfExists('assignment_member_role_events_v1');
    }
};
