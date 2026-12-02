<?php
declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up():void
    {
        Schema::create('assignment_media_reviews_v1',static function(Blueprint $t):void{
            $t->uuid('grant_id')->primary();
            $t->foreign('grant_id')->references('id')->on('media_recipient_grants_v1')->cascadeOnDelete();
            $t->foreignUuid('assignment_id')->constrained('assignment_records_v1')->cascadeOnDelete();
            $t->foreignUuid('reviewer_account_id')->constrained('identity_accounts')->cascadeOnDelete();
            $t->longText('contract_json');
            $t->text('reviewer_signature');
            $t->timestampTz('created_at');
        });
    }
    public function down():void
    {
        if(DB::table('assignment_media_reviews_v1')->exists())
            throw new \RuntimeException('pb3.assignment_review.rollback_forbidden');
        Schema::dropIfExists('assignment_media_reviews_v1');
    }
};
