<?php
declare(strict_types=1);

namespace App\Console\Commands;

use App\Assignments\AssignmentOwnedRetentionDeletion;
use Illuminate\Console\Command;

final class AssignmentOwnerDelete extends Command
{
    protected $signature='pb3:assignment-owner-delete {--batch=100}';
    protected $description='Mark eligible owner-owned P2 assignment assets for existing verified media GC';
    public function handle(AssignmentOwnedRetentionDeletion $lifecycle):int
    {
        if(!AssignmentOwnedRetentionDeletion::enabled())return self::FAILURE;
        $results=[];
        foreach($lifecycle->dueIds((int)$this->option('batch')) as $id){
            $result=$lifecycle->mark($id);
            $results[$result]=($results[$result]??0)+1;
        }
        $this->line(json_encode($results,JSON_THROW_ON_ERROR));
        return self::SUCCESS;
    }
}
