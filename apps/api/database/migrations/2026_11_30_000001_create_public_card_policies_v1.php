<?php
declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up():void
    {
        Schema::create('public_card_policies_v1',static function(Blueprint $t):void{
            $t->string('kind',10);
            $t->uuid('subject_id');
            $t->foreignUuid('account_id')->constrained('identity_accounts')->cascadeOnDelete();
            $t->unsignedInteger('revision');
            $t->char('contract_hash',64);
            $t->text('contract_json');
            $t->text('signature');
            $t->primary(['kind','subject_id']);
        });
    }

    public function down():void
    {
        Schema::dropIfExists('public_card_policies_v1');
    }
};
