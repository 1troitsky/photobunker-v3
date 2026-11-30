<?php
declare(strict_types=1);

namespace App\PublicCard;

use App\Assignments\AssignmentContract;
use App\Assignments\AssignmentGrantScope;
use App\Identity\Protocol;
use App\Photo\PhotoSync;
use Illuminate\Support\Facades\DB;

/** A private submission establishes provenance. The author's separate signed
 * Public Card contract is what authorizes public access to a new ciphertext.
 */
final class SubmittedPhotoPublication
{
    public static function resolve(object $source, object $author, ?array $capture): ?array
    {
        $submission = DB::table('assignment_submissions_v1')->where('photo_id', $source->id)->first();
        if (!$submission) {
            abort_if($capture !== null && ($capture['ownerAccountId'] ?? null) !== $author->id, 403);
            return null;
        }

        $assignment = DB::table('assignment_records_v1')->where('id', $submission->assignment_id)->first();
        abort_unless($assignment && $assignment->owner_account_id !== $author->id
            && $submission->contributor_account_id === $author->id
            && hash_equals($source->contract_hash, hash('sha256', $source->contract_json)), 403);
        if ($capture !== null) {
            abort_unless(($capture['assignmentId'] ?? null) === $assignment->id
                && ($capture['ownerAccountId'] ?? null) === $assignment->owner_account_id
                && ($capture['policyRevision'] ?? null) === (int) $submission->policy_revision, 403);
        }

        $contract = AssignmentContract::signed($submission->contract_json, $submission->contributor_signature,
            $author->account_spki, 'pb3.assignment-submit.v1', [
                'version','submissionId','operationId','assignmentId','contributorAccountId',
                'photoId','photoGrantId','policyRevision','kind',
            ]);
        AssignmentContract::submission($contract, $author->id, $assignment->id);
        abort_unless($contract['submissionId'] === $submission->id
            && $contract['operationId'] === $submission->operation_id
            && $contract['photoId'] === $source->id
            && $contract['photoGrantId'] === $submission->photo_grant_id
            && $contract['policyRevision'] === (int) $submission->policy_revision
            && hash_equals($submission->contract_hash, hash('sha256', $submission->contract_json)), 403);

        $inviteId = AssignmentGrantScope::requireAccepted($assignment->id, $assignment->owner_account_id, $author->id);
        $grant = DB::table('photo_access_grants')->where('id', $submission->photo_grant_id)
            ->where('photo_id', $source->id)->where('owner_account_id', $author->id)
            ->where('recipient_account_id', $assignment->owner_account_id)->where('state', 'active')->first();
        abort_unless($grant && (int) $grant->expires_at > PhotoSync::nowMs(), 403);
        $receipt = json_decode($grant->contract_json, true, 32);
        $version = $receipt['version'] ?? null;
        abort_unless(in_array($version, [1, 2], true) && ($receipt['scope'] ?? null) === 'read'
            && ($receipt['grantId'] ?? null) === $grant->id && ($receipt['photoId'] ?? null) === $source->id
            && ($receipt['ownerAccountId'] ?? null) === $author->id
            && ($receipt['recipientAccountId'] ?? null) === $assignment->owner_account_id
            && ($receipt['expiresAt'] ?? null) === (int) $grant->expires_at
            && ($version === 2
                ? ($receipt['assignmentId'] ?? null) === $assignment->id && $grant->assignment_id === $assignment->id
                : $capture === null && $grant->assignment_id === null)
            && hash_equals($grant->contract_hash, hash('sha256', $grant->contract_json))
            && Protocol::verify($author->account_spki, "pb3.photo-grant.v".$version."\n".$grant->contract_json,
                $grant->account_signature), 403);

        $assignmentOwner = DB::table('identity_accounts')->where('id', $assignment->owner_account_id)
            ->where('status', 'ready')->first();
        abort_unless($assignmentOwner, 403);
        return [
            'assignment' => $assignment,
            'owner' => $assignmentOwner,
            'expiresAt' => (int) $grant->expires_at,
            'binding' => $submission->contract_hash.$grant->contract_hash.$inviteId,
        ];
    }
}
