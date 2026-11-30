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
    public static function resolve(string $kind, object $source, object $author, ?array $capture): ?array
    {
        $media = $kind === 'media';
        $idField = $media ? 'media_id' : 'photo_id';
        $grantField = $media ? 'media_grant_id' : 'photo_grant_id';
        $table = $media ? 'assignment_media_submissions_v1' : 'assignment_submissions_v1';
        $submission = DB::table($table)->where($idField, $source->id)->first();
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

        self::verifySubmission($media, $submission, $source, $assignment, $author);
        $inviteId = AssignmentGrantScope::requireAccepted($assignment->id, $assignment->owner_account_id, $author->id);
        $grantTable = $media ? 'media_recipient_grants_v1' : 'photo_access_grants';
        $grant = DB::table($grantTable)->where('id', $submission->$grantField)
            ->where($idField, $source->id)->where('owner_account_id', $author->id)
            ->where('recipient_account_id', $assignment->owner_account_id)->where('state', 'active')->first();
        abort_unless($grant && (int) $grant->expires_at > PhotoSync::nowMs(), 403);
        self::verifyGrant($media, $grant, $source, $assignment, $author, $capture !== null);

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

    private static function verifySubmission(
        bool $media, object $submission, object $source, object $assignment, object $author
    ): void {
        $idKey = $media ? 'mediaId' : 'photoId';
        $grantKey = $media ? 'mediaGrantId' : 'photoGrantId';
        $grantField = $media ? 'media_grant_id' : 'photo_grant_id';
        $fields = ['version','submissionId','operationId','assignmentId','contributorAccountId',
            $idKey,$grantKey,'policyRevision','kind'];
        $domain = 'pb3.assignment-submit.v1';
        if ($media) {
            $candidate = json_decode($submission->contract_json, true, 32);
            $version = $candidate['version'] ?? null;
            abort_unless(in_array($version, [3, 4], true) && $submission->media_type === 'photo', 403);
            $domain = 'pb3.assignment-media-submit.v'.$version;
            array_push($fields, 'mediaContractHash','policyHash');
            if ($version === 4) {
                array_push($fields, 'captureContract','captureSignature');
            }
        }
        $contract = AssignmentContract::signed($submission->contract_json, $submission->contributor_signature,
            $author->account_spki, $domain, $fields);
        if ($media) {
            AssignmentContract::mediaSubmission($contract, $author->id, $assignment->id);
            abort_unless($contract['mediaContractHash'] === $source->contract_hash
                && $contract['mediaContractHash'] === $submission->media_contract_hash
                && $contract['policyHash'] === $submission->policy_hash, 403);
        } else {
            AssignmentContract::submission($contract, $author->id, $assignment->id);
        }
        abort_unless($contract['submissionId'] === $submission->id
            && $contract['operationId'] === $submission->operation_id
            && $contract[$idKey] === $source->id
            && $contract[$grantKey] === $submission->$grantField
            && $contract['policyRevision'] === (int) $submission->policy_revision
            && hash_equals($submission->contract_hash, hash('sha256', $submission->contract_json)), 403);
    }

    private static function verifyGrant(
        bool $media, object $grant, object $source, object $assignment, object $author, bool $captured
    ): void {
        $receipt = json_decode($grant->contract_json, true, 32);
        $version = $receipt['version'] ?? null;
        $idKey = $media ? 'mediaId' : 'photoId';
        $domain = $media ? 'pb3.media-grant.v' : 'pb3.photo-grant.v';
        abort_unless(in_array($version, [1, 2], true) && ($receipt['scope'] ?? null) === 'read'
            && ($receipt['grantId'] ?? null) === $grant->id && ($receipt[$idKey] ?? null) === $source->id
            && ($receipt['ownerAccountId'] ?? null) === $author->id
            && ($receipt['recipientAccountId'] ?? null) === $assignment->owner_account_id
            && ($receipt['expiresAt'] ?? null) === (int) $grant->expires_at
            && ($version === 2
                ? ($receipt['assignmentId'] ?? null) === $assignment->id && $grant->assignment_id === $assignment->id
                : !$media && !$captured && $grant->assignment_id === null)
            && (!$media || (($receipt['mediaContractHash'] ?? null) === $source->contract_hash
                && $grant->media_contract_hash === $source->contract_hash))
            && hash_equals($grant->contract_hash, hash('sha256', $grant->contract_json))
            && Protocol::verify($author->account_spki, $domain.$version."\n".$grant->contract_json,
                $grant->account_signature), 403);
    }
}
