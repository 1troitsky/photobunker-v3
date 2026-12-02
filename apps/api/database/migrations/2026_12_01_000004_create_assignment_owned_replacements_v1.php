<?php
declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up():void
    {
        Schema::create('assignment_owned_replacements_v1',static function(Blueprint $t):void{
            // Opaque historical receipt survives physical media cleanup,
            // but is removed with its owning assignment/account.
            $t->uuid('source_media_id')->primary();
            $t->uuid('replacement_media_id')->unique();
            $t->foreignUuid('assignment_id')->constrained('assignment_records_v1')->cascadeOnDelete();
            $t->foreignUuid('owner_account_id')->constrained('identity_accounts')->cascadeOnDelete();
            $t->unsignedBigInteger('file_number');
            $t->char('contract_hash',64);
            $t->longText('contract_json');
            $t->text('account_signature');
            $t->timestampTz('created_at');
            $t->index(['owner_account_id','source_media_id']);
        });
    }
    public function down():void
    {
        if(DB::table('assignment_owned_replacements_v1')->exists())
            throw new \RuntimeException('pb3.assignment_replacement.rollback_forbidden');
        Schema::dropIfExists('assignment_owned_replacements_v1');
    }
};
