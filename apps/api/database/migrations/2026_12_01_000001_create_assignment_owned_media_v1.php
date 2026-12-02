<?php
declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up():void
    {
        Schema::create('assignment_owned_media_v1',static function(Blueprint $t):void{
            $t->foreignUuid('media_id')->constrained('media_files_v1')->cascadeOnDelete();
            $t->primary('media_id');
            $t->foreignUuid('assignment_id')->constrained('assignment_records_v1')->cascadeOnDelete();
            $t->foreignUuid('owner_account_id')->constrained('identity_accounts');
            $t->string('media_type',8);
            $t->char('media_contract_hash',64);
            $t->char('capture_hash',64);
            $t->longText('capture_contract');
            $t->text('capture_signature');
            $t->timestampTz('created_at');
            $t->index(['assignment_id','media_type'],'assignment_owned_media_counts');
        });
    }
    public function down():void
    {
        if(\Illuminate\Support\Facades\DB::table('assignment_owned_media_v1')->exists())
            throw new \RuntimeException('pb3.owned_media_binding.rollback_forbidden');
        Schema::dropIfExists('assignment_owned_media_v1');
    }
};
