<?php
declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up():void
    {
        Schema::table('assignment_owned_media_v1',static function(Blueprint $t):void{
            // Opaque source ID survives normal TTL cleanup; no cascading
            // deletion from source to independently encrypted derivatives.
            $t->uuid('edited_from_media_id')->nullable()->index();
        });
    }
    public function down():void
    {
        if(DB::table('assignment_owned_media_v1')->whereNotNull('edited_from_media_id')->exists())
            throw new \RuntimeException('pb3.assignment_edits.rollback_forbidden');
        Schema::table('assignment_owned_media_v1',static function(Blueprint $t):void{
            $t->dropIndex(['edited_from_media_id']);
            $t->dropColumn('edited_from_media_id');
        });
    }
};
