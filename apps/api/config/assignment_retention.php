<?php
declare(strict_types=1);

return [
    // This enables ONLY scheduled logical tombstone reconciliation. The
    // authoritative API deadline gates always apply, even when disabled.
    // No setting here grants a right to physically delete contributor media.
    'owner_delete_enabled'=>filter_var(env('PB3_ENABLE_ASSIGNMENT_OWNER_DELETE',false),FILTER_VALIDATE_BOOL),
    'enabled'=>filter_var(env('PB3_ENABLE_ASSIGNMENT_RETENTION',false),
        FILTER_VALIDATE_BOOL),
];
