<?php
declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up():void
    {
        Schema::create('photo_detail_revisions_v1',static function(Blueprint $t):void{
            $t->foreignUuid('photo_id')->primary()->constrained('photo_records')->cascadeOnDelete();
            $t->unsignedInteger('revision');
            $t->char('contract_hash',64);
            $t->text('contract_json');
            $t->text('signature');
            $t->timestampTz('updated_at');
        });
        Schema::create('team_profile_revisions_v1',static function(Blueprint $t):void{
            $t->foreignUuid('team_id')->primary()->constrained('team_records_v1')->cascadeOnDelete();
            $t->unsignedInteger('revision');
            $t->char('contract_hash',64);
            $t->text('contract_json');
            $t->text('signature');
            $t->timestampTz('updated_at');
        });
    }

    public function down():void
    {
        throw new RuntimeException('pb3.private_edits.rollback_forbidden');
    }
};
