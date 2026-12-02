<?php
declare(strict_types=1);

namespace Tests\Feature;

use App\Identity\Protocol as P;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Signed key directory + grant ACL. All ciphertext is synthetic. Actual ECDH
 * and cross-device AES-GCM receive/decrypt are checked in browser integration.
 */
final class PhotoGrantTest extends TestCase
{
    use RefreshDatabase;

    private array $people=[];
    private string $photoId;
    private array $assets=[];

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('ciphertext');
        foreach(['owner','recipient','unrelated'] as $role)$this->newAccount($role);

        $this->photoId=(string)Str::uuid();
        $owner=$this->people['owner'];
        DB::table('photo_records')->insert([
            'id'=>$this->photoId,'account_id'=>$owner['id'],'device_id'=>$owner['device'],
            'operation_id'=>(string)Str::uuid(),'state'=>'active',
            'expires_at'=>now()->addDay()->getTimestampMs(),
            'contract_hash'=>str_repeat('a',64),'contract_json'=>'{}',
            'signature'=>'fixture','created_at'=>now(),'updated_at'=>now(),
        ]);
        foreach(['master','metadata'] as $kind) {
            $id=(string)Str::uuid();
            $bytes=random_bytes($kind==='master'?256:96);
            $key='cipher/v1/'.$owner['id'].'/'.$this->photoId.'/'.$id;
            Storage::disk('ciphertext')->put($key,$bytes);
            DB::table('photo_objects')->insert([
                'id'=>$id,'photo_id'=>$this->photoId,'kind'=>$kind,'revision'=>1,
                'bytes'=>strlen($bytes),'sha256'=>hash('sha256',$bytes),
                'manifest_json'=>'{}','object_key'=>$key,
                'state'=>'active','created_at'=>now(),'updated_at'=>now(),
            ]);
            DB::table('storage_locations')->insert([
                'id'=>(string)Str::uuid(),'asset_id'=>$id,'provider'=>'app_s3',
                'object_key'=>$key,'bytes'=>strlen($bytes),'sha256'=>hash('sha256',$bytes),
                'state'=>'active','created_at'=>now(),'updated_at'=>now(),
            ]);
            $this->assets[]=['assetId'=>$id,'ephemeralSpki'=>$owner['spki'],
                'salt'=>P::encode(random_bytes(16)),'iv'=>P::encode(random_bytes(12)),
                'ciphertext'=>P::encode(random_bytes(48))];
        }
        usort($this->assets,fn($a,$b)=>strcmp($a['assetId'],$b['assetId']));
    }

    private function newAccount(string $role):void
    {
        $pair=openssl_pkey_new(['private_key_type'=>OPENSSL_KEYTYPE_EC,'curve_name'=>'prime256v1']);
        $pem=openssl_pkey_get_details($pair)['key'];
        $spki=P::encode(base64_decode(preg_replace('/-----[^-]+-----|\s+/','',$pem)));
        $id=(string)Str::uuid();
        $device=(string)Str::uuid();
        $this->people[$role]=['id'=>$id,'device'=>$device,'signer'=>$pair,'spki'=>$spki];
        DB::table('identity_accounts')->insert([
            'id'=>$id,'operation_id'=>(string)Str::uuid(),
            'prepare_hash'=>str_repeat('d',64),'status'=>'ready',
            'account_spki'=>$spki,'reserved_until'=>now()->addDay(),
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        DB::table('identity_devices')->insert([
            'id'=>$device,'account_id'=>$id,'signing_spki'=>$spki,
            'created_at'=>now(),'updated_at'=>now(),
        ]);
    }

    private function become(string $role):void
    {
        $p=$this->people[$role];
        $this->withSession(['identity_account'=>$p['id'],'identity_device'=>$p['device'],
            'identity_issued'=>time()])->withHeader('Origin','https://localhost');
    }

    private function signature(string $role,string $message):string
    {
        openssl_sign($message,$der,$this->people[$role]['signer'],OPENSSL_ALGO_SHA256);
        $i=2;$parts=[];
        foreach([0,1] as $_){
            if(ord($der[$i++])!==2)throw new \RuntimeException('bad test DER');
            $length=ord($der[$i++]);
            $part=substr($der,$i,$length);$i+=$length;
            $parts[]=str_pad(ltrim($part,"\0"),32,"\0",STR_PAD_LEFT);
        }
        return P::encode(implode('',$parts));
    }

    private function publishRecipientKey():string
    {
        $this->become('recipient');
        $p=$this->people['recipient'];
        $seal=['iv'=>P::encode(random_bytes(12)),
            'ciphertext'=>P::encode(random_bytes(64))];
        $descriptor=json_encode([
            'version'=>1,'accountId'=>$p['id'],'exchangeSpki'=>$p['spki'],
            'sealedDigest'=>hash('sha256',json_encode($seal,JSON_UNESCAPED_SLASHES)),
        ],JSON_UNESCAPED_SLASHES);
        $this->postJson('/shares/v1/keys',[
            'descriptor'=>$descriptor,'sealedPrivate'=>$seal,
            'signature'=>$this->signature('recipient',"pb3.recipient-key.v1\n".$descriptor),
        ])->assertCreated();
        return hash('sha256',$descriptor);
    }

    private function contract(string $keyDigest,?int $expiresAt=null):array
    {
        $contract=json_encode([
            'version'=>1,'grantId'=>(string)Str::uuid(),'photoId'=>$this->photoId,
            'ownerAccountId'=>$this->people['owner']['id'],
            'recipientAccountId'=>$this->people['recipient']['id'],
            'recipientKeyDigest'=>$keyDigest,'scope'=>'read',
            'expiresAt'=>$expiresAt??now()->addHour()->getTimestampMs(),
            'assets'=>$this->assets,
        ],JSON_UNESCAPED_SLASHES);
        return ['contract'=>$contract,
            'signature'=>$this->signature('owner',"pb3.photo-grant.v1\n".$contract)];
    }

    /** Contributor owns the photo; the OTHER account owns Fieldwork. */
    private function acceptedAssignment():string
    {
        $id=(string)Str::uuid();
        $fieldworkOwner=$this->people['recipient']['id'];
        $contributor=$this->people['owner']['id'];
        $operation=(string)Str::uuid();
        $start=now()->subHour()->getTimestampMs();
        $envelope=['version'=>1,'iv'=>P::encode(random_bytes(12)),
            'ciphertext'=>P::encode(random_bytes(64)),
            'wrappedKey'=>['iv'=>P::encode(random_bytes(12)),'ciphertext'=>P::encode(random_bytes(48))]];
        $root=json_encode([
            'version'=>1,'assignmentId'=>$id,'operationId'=>$operation,
            'ownerAccountId'=>$fieldworkOwner,'revision'=>1,'policyRevision'=>1,
            'state'=>'active','startsAt'=>$start,'endsAt'=>null,'photoGoal'=>null,
            'allowedMedia'=>['photo'],'privateEnvelope'=>$envelope,
        ],JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        $rootHash=hash('sha256',$root);
        DB::table('assignment_records_v1')->insert([
            'id'=>$id,'owner_account_id'=>$fieldworkOwner,
            'operation_id'=>$operation,
            'contract_hash'=>$rootHash,'contract_json'=>$root,
            'owner_signature'=>$this->signature('recipient',"pb3.assignment.v1\n".$root),
            'private_envelope_json'=>json_encode($envelope,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR),
            'state'=>'active','starts_at'=>$start,
            'ends_at'=>null,'created_at'=>now(),'updated_at'=>now(),
        ]);
        DB::table('assignment_invites_v1')->insert([
            'id'=>(string)Str::uuid(),'assignment_id'=>$id,
            'owner_account_id'=>$fieldworkOwner,
            'recipient_account_id'=>$contributor,'role'=>'contributor',
            'state'=>'accepted','recipient_key_digest'=>str_repeat('b',64),
            'contract_hash'=>str_repeat('c',64),'contract_json'=>'{}',
            'owner_signature'=>'fixture',
            'expires_at'=>now()->addDay()->getTimestampMs(),
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        return $id;
    }

    private function scopePhotoGrant(array $old,string $assignmentId):array
    {
        $values=json_decode($old['contract'],true,32,JSON_THROW_ON_ERROR);
        $c=[];
        foreach($values as $key=>$value){
            $c[$key]=$key==='version'?2:$value;
            if($key==='recipientAccountId')$c['assignmentId']=$assignmentId;
        }
        $json=json_encode($c,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        return [
            'contract'=>$json,
            'signature'=>$this->signature('owner',
                "pb3.photo-grant.v2\n".$json),
        ];
    }

    public function test_assignment_import_disabled_rejects_personal_photo_grant_without_blocking_independent_share():void
    {
        $digest=$this->publishRecipientKey();
        $assignmentId=$this->acceptedAssignment();
        $a=DB::table('assignment_records_v1')->where('id',$assignmentId)->first();
        $empty=['allowedCategories'=>[],'requiredTags'=>[]];
        $rules=['requiredCategory'=>false,'descriptionMinLength'=>0,'requiredGps'=>false];
        $body=json_encode([
            'version'=>7,'operationId'=>(string)Str::uuid(),'assignmentId'=>$assignmentId,
            'ownerAccountId'=>$a->owner_account_id,'rootPolicyHash'=>$a->contract_hash,
            'previousPolicyHash'=>$a->contract_hash,'fromPolicyRevision'=>1,'toPolicyRevision'=>2,
            'photoGoal'=>null,'allowedMedia'=>['photo'],...$rules,
            'videoGoal'=>null,'audioGoal'=>null,'videoRequirements'=>$rules,'audioRequirements'=>$rules,
            'photoAdvanced'=>$empty,'videoAdvanced'=>$empty,'audioAdvanced'=>$empty,'allowImport'=>false,
        ],JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        $this->become('recipient');
        $this->postJson('/assignments/v1/'.$assignmentId.'/policy',[
            'contract'=>$body,'signature'=>$this->signature('recipient',"pb3.assignment-policy.v7\n".$body),
        ])->assertOk();
        $this->become('owner');
        $personal=$this->contract($digest);
        $scoped=$this->scopePhotoGrant($this->contract($digest),$assignmentId);
        $this->postJson('/shares/v1/grants',$scoped)->assertConflict();
        $this->assertDatabaseCount('photo_access_grants',0);
        $this->postJson('/shares/v1/grants',$personal)->assertCreated();
        // The legacy uploaded photo fixture now represents an already accepted
        // assignment-bound capture. The original device upload validation is separate.
        $capture=['version'=>2,'capture'=>['assignmentId'=>$assignmentId,
            'ownerAccountId'=>$a->owner_account_id,'policyRevision'=>2,
            'policyHash'=>hash('sha256',$body),'capturedAt'=>now()->getTimestampMs()]];
        DB::table('photo_records')->where('id',$this->photoId)->update([
            'contract_json'=>json_encode($capture,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR),
        ]);
        $this->postJson('/shares/v1/grants',$scoped)->assertCreated();
        $this->assertDatabaseCount('photo_access_grants',2);
    }

    public function test_p1_personal_sharing_cannot_bypass_current_assignment_view_ceiling():void
    {
        $digest=$this->publishRecipientKey();$assignmentId=$this->acceptedAssignment();
        $this->become('owner');
        $existing=$this->contract($digest);$this->postJson('/shares/v1/grants',$existing)->assertCreated();
        $scoped=$this->scopePhotoGrant($this->contract($digest),$assignmentId);
        $this->postJson('/shares/v1/grants',$scoped)->assertCreated();
        $a=DB::table('assignment_records_v1')->where('id',$assignmentId)->first();
        // Projection of an owner-signed policy amendment; admission of its
        // full transport shape is covered by AssignmentV1Test.
        $policy=json_encode(['version'=>12,'assignmentId'=>$a->id,'ownerAccountId'=>$a->owner_account_id,
            'rootPolicyHash'=>hash('sha256',$a->contract_json),'toPolicyRevision'=>2,
            'viewMode'=>'preview','allowShare'=>true],JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        DB::table('assignment_records_v1')->where('id',$a->id)->update([
            'policy_revision'=>2,'latest_policy_contract'=>$policy,
            'latest_policy_signature'=>$this->signature('recipient',"pb3.assignment-policy.v12\n".$policy),
        ]);
        $this->postJson('/shares/v1/grants',$this->contract($digest))->assertConflict();
        $this->postJson('/shares/v1/grants',$existing)->assertOk()->assertJsonPath('unchanged',true);
        $this->become('recipient');
        $this->getJson('/shares/v1/grants/'.json_decode($existing['contract'],true)['grantId'])->assertOk();
        $this->assertDatabaseCount('photo_access_grants',2);
    }

    public function test_assignment_capture_is_subject_to_sharing_policy_before_any_submission_or_grant():void
    {
        $digest=$this->publishRecipientKey();
        $id=$this->acceptedAssignment();
        $assignment=DB::table('assignment_records_v1')->where('id',$id)->first();
        $upload=json_encode(['version'=>2,'capture'=>['assignmentId'=>$id,
            'ownerAccountId'=>$assignment->owner_account_id]],JSON_THROW_ON_ERROR);
        DB::table('photo_records')->where('id',$this->photoId)->update([
            'contract_json'=>$upload,'contract_hash'=>hash('sha256',$upload),
        ]);
        $policy=json_encode(['version'=>12,'assignmentId'=>$id,'ownerAccountId'=>$assignment->owner_account_id,
            'rootPolicyHash'=>hash('sha256',$assignment->contract_json),'toPolicyRevision'=>2,
            'viewMode'=>'full','allowShare'=>false],JSON_THROW_ON_ERROR);
        DB::table('assignment_records_v1')->where('id',$id)->update([
            'policy_revision'=>2,'latest_policy_contract'=>$policy,
            'latest_policy_signature'=>$this->signature('recipient',"pb3.assignment-policy.v12\n".$policy),
        ]);
        $this->become('owner');
        $this->postJson('/shares/v1/grants',$this->contract($digest))->assertConflict();
        $this->assertDatabaseCount('photo_access_grants',0);
    }

    public function test_scoped_photo_grant_blocks_migration_rollback_even_if_revoked():void
    {
        $digest=$this->publishRecipientKey();
        $assignmentId=$this->acceptedAssignment();
        $this->become('owner');
        $input=$this->scopePhotoGrant($this->contract($digest),$assignmentId);
        $id=json_decode($input['contract'],true,32,JSON_THROW_ON_ERROR)['grantId'];
        $this->postJson('/shares/v1/grants',$input)->assertCreated();
        // Revocation is not permission to erase immutable scope history.
        DB::table('photo_access_grants')->where('id',$id)
            ->update(['state'=>'revoked']);
        $migration=require database_path(
            'migrations/2026_11_10_000006_add_assignment_scoped_recipient_grants.php'
        );
        try{
            $migration->down();
            $this->fail('Rollback must reject even revoked scoped grants.');
        }catch(\RuntimeException $e){
            $this->assertSame('pb3.scoped_grants.rollback_forbidden',$e->getMessage());
        }
        $this->assertTrue(Schema::hasColumn('photo_access_grants','assignment_id'));
        $this->assertTrue(Schema::hasColumn('media_recipient_grants_v1','assignment_id'));
        $this->assertDatabaseHas('photo_access_grants',[
            'id'=>$id,'assignment_id'=>$assignmentId,'state'=>'revoked',
        ]);
    }

    public function test_p1_22_scoped_grant_expires_with_fieldwork_but_personal_v1_survives():void
    {
        $digest=$this->publishRecipientKey();
        $assignmentId=$this->acceptedAssignment();
        $this->become('owner');
        $input=$this->scopePhotoGrant($this->contract($digest),$assignmentId);
        $id=json_decode($input['contract'],true,32,JSON_THROW_ON_ERROR)['grantId'];
        $this->postJson('/shares/v1/grants',$input)->assertCreated();
        $this->postJson('/shares/v1/grants',$input)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->assertDatabaseHas('photo_access_grants',[
            'id'=>$id,'assignment_id'=>$assignmentId,'state'=>'active',
        ]);
        $personal=$this->contract($digest);
        $personalId=json_decode($personal['contract'],true,32,JSON_THROW_ON_ERROR)['grantId'];
        $this->postJson('/shares/v1/grants',$personal)->assertCreated();

        $this->become('recipient');
        $this->getJson('/shares/v1/grants/'.$id)->assertOk();
        $this->get('/shares/v1/grants/'.$id.'/objects/'.$this->assets[0]['assetId'])
            ->assertOk();
        DB::table('assignment_records_v1')->where('id',$assignmentId)
            ->update(['files_access_until'=>now()->subMinute()->getTimestampMs()]);
        $this->getJson('/shares/v1/grants/'.$id)->assertGone();
        $this->get('/shares/v1/grants/'.$id.'/objects/'.$this->assets[0]['assetId'])
            ->assertGone();
        $visible=$this->getJson('/shares/v1/received')->assertOk()->json('items');
        $this->assertNotContains($id,array_column($visible,'grantId'));
        $this->assertContains($personalId,array_column($visible,'grantId'));
        $this->getJson('/shares/v1/grants/'.$personalId)->assertOk();
        $this->get('/shares/v1/grants/'.$personalId.'/objects/'.$this->assets[0]['assetId'])
            ->assertOk();
        $this->assertDatabaseHas('photo_records',['id'=>$this->photoId,'state'=>'active']);
        $this->assertDatabaseHas('photo_access_grants',['id'=>$id,'state'=>'active']);
        $this->assertDatabaseCount('photo_objects',2);
    }

    public function test_p1_scoped_recipient_grant_denies_read_after_contributor_membership_withdrawal_but_personal_v1_survives():void
    {
        $digest=$this->publishRecipientKey();
        $assignmentId=$this->acceptedAssignment();
        $this->become('owner');
        $scoped=$this->scopePhotoGrant($this->contract($digest),$assignmentId);
        $scopedId=json_decode($scoped['contract'],true,32,JSON_THROW_ON_ERROR)['grantId'];
        $this->postJson('/shares/v1/grants',$scoped)->assertCreated();
        $personal=$this->contract($digest);
        $personalId=json_decode($personal['contract'],true,32,JSON_THROW_ON_ERROR)['grantId'];
        $this->postJson('/shares/v1/grants',$personal)->assertCreated();

        $this->become('recipient');
        $scopedPath='/shares/v1/grants/'.$scopedId;
        $personalPath='/shares/v1/grants/'.$personalId;
        $asset='/objects/'.$this->assets[0]['assetId'];
        $this->getJson($scopedPath)->assertOk();
        $this->get($scopedPath.$asset)->assertOk();

        // Simulate future signed membership removal, not physical cleanup.
        // The grant and ciphertext stay stored; read-time P1 v2 ACL stops.
        DB::table('assignment_invites_v1')
            ->where('assignment_id',$assignmentId)
            ->where('recipient_account_id',$this->people['owner']['id'])
            ->update(['state'=>'pending']);
        $this->getJson($scopedPath)->assertGone();
        $this->get($scopedPath.$asset)->assertGone();
        $visible=$this->getJson('/shares/v1/received')->assertOk()->json('items');
        $this->assertNotContains($scopedId,array_column($visible,'grantId'));
        $this->assertContains($personalId,array_column($visible,'grantId'));
        $this->getJson($personalPath)->assertOk();
        $this->get($personalPath.$asset)->assertOk();
        $this->assertDatabaseHas('photo_records',['id'=>$this->photoId,'state'=>'active']);
        $this->assertDatabaseHas('photo_access_grants',[
            'id'=>$scopedId,'state'=>'active','assignment_id'=>$assignmentId,
        ]);

        // A restored accepted membership can resume an otherwise valid grant.
        DB::table('assignment_invites_v1')
            ->where('assignment_id',$assignmentId)
            ->where('recipient_account_id',$this->people['owner']['id'])
            ->update(['state'=>'accepted']);
        $this->getJson($scopedPath)->assertOk();
        $this->get($scopedPath.$asset)->assertOk();
        // A signed removal record wins even if an operator/migration
        // accidentally reverts the mutable membership to 'accepted'.
        $invite=DB::table('assignment_invites_v1')
            ->where('assignment_id',$assignmentId)->first();
        $operationId=(string)Str::uuid();
        $proof=json_encode([
            'version'=>1,'action'=>'remove','operationId'=>$operationId,
            'assignmentId'=>$assignmentId,'inviteId'=>$invite->id,
            'ownerAccountId'=>$this->people['recipient']['id'],
            'recipientAccountId'=>$this->people['owner']['id'],
        ],JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        DB::table('assignment_member_removals_v1')->insert([
            'operation_id'=>$operationId,'assignment_id'=>$assignmentId,
            'invite_id'=>$invite->id,
            'owner_account_id'=>$this->people['recipient']['id'],
            'recipient_account_id'=>$this->people['owner']['id'],
            'contract_hash'=>hash('sha256',$proof),'contract_json'=>$proof,
            'owner_signature'=>$this->signature('recipient',
                "pb3.assignment-member-remove.v1\n".$proof),
            'created_at'=>now(),
        ]);
        $this->getJson($scopedPath)->assertGone();
        $this->get($scopedPath.$asset)->assertGone();
        $this->getJson($personalPath)->assertOk();
        $this->get($personalPath.$asset)->assertOk();
    }

    public function test_p1_22_scoped_grant_rejects_pending_wrong_owner_bad_domain_and_cutoff():void
    {
        $digest=$this->publishRecipientKey();
        $assignmentId=$this->acceptedAssignment();
        $this->become('owner');
        $base=$this->scopePhotoGrant($this->contract($digest),$assignmentId);
        DB::table('assignment_invites_v1')->where('assignment_id',$assignmentId)
            ->update(['state'=>'pending']);
        $this->postJson('/shares/v1/grants',$base)->assertForbidden();
        DB::table('assignment_invites_v1')->where('assignment_id',$assignmentId)
            ->update(['state'=>'accepted']);
        $bad=$base;
        $bad['signature']=$this->signature('owner',
            "pb3.photo-grant.v1\n".$base['contract']);
        $this->postJson('/shares/v1/grants',$bad)->assertUnauthorized();
        DB::table('assignment_records_v1')->where('id',$assignmentId)
            ->update(['files_access_until'=>now()->addMinutes(5)->getTimestampMs()]);
        $this->postJson('/shares/v1/grants',$base)->assertUnprocessable();
        DB::table('assignment_records_v1')->where('id',$assignmentId)
            ->update(['files_access_until'=>null,'owner_account_id'=>$this->people['unrelated']['id']]);
        $this->postJson('/shares/v1/grants',$base)->assertForbidden();
        $this->assertDatabaseCount('photo_access_grants',0);
    }

    public function test_directory_is_account_signed_and_immutable():void
    {
        $digest=$this->publishRecipientKey();
        $id=$this->people['recipient']['id'];
        $this->getJson('/shares/v1/keys/'.$id)->assertOk()
            ->assertJsonPath('descriptorHash',$digest);
        $this->getJson('/shares/v1/keys/me')->assertOk()
            ->assertJsonPath('present',true);
        $bad=$this->people['recipient'];
        $descriptor=json_encode(['version'=>1,'accountId'=>$bad['id'],
            'exchangeSpki'=>$bad['spki'],'sealedDigest'=>str_repeat('0',64)]);
        $this->postJson('/shares/v1/keys',[
            'descriptor'=>$descriptor,'signature'=>P::encode(random_bytes(64)),
            'sealedPrivate'=>['iv'=>P::encode(random_bytes(12)),
                'ciphertext'=>P::encode(random_bytes(64))],
        ])->assertStatus(422);
    }

    public function test_signed_grant_is_idempotent_and_recipient_acl_is_enforced():void
    {
        $keyDigest=$this->publishRecipientKey();
        $this->become('owner');
        $input=$this->contract($keyDigest);
        $id=json_decode($input['contract'],true)['grantId'];
        $this->postJson('/shares/v1/grants',$input)->assertCreated();
        $this->postJson('/shares/v1/grants',$input)->assertOk()->assertJsonPath('unchanged',true);
        $this->get('/shares/v1/grants/'.$id)->assertNotFound(); // owner is NOT recipient

        $this->become('unrelated');
        $this->getJson('/shares/v1/received')->assertOk()->assertJsonPath('items',[]);
        $this->getJson('/shares/v1/grants/'.$id)->assertNotFound();
        $this->get('/shares/v1/grants/'.$id.'/objects/'.$this->assets[0]['assetId'])
            ->assertNotFound();

        $this->become('recipient');
        $this->getJson('/shares/v1/received')->assertOk()
            ->assertJsonPath('items.0.grantId',$id);
        $this->getJson('/shares/v1/grants/'.$id)->assertOk()
            ->assertJsonPath('ownerAccountSpki',$this->people['owner']['spki']);
        $this->get('/shares/v1/grants/'.$id.'/objects/'.$this->assets[0]['assetId'])
            ->assertOk();
    }

    public function test_revoke_denies_future_reads_without_deleting_owner_photo():void
    {
        $keyDigest=$this->publishRecipientKey();
        $this->become('owner');
        $input=$this->contract($keyDigest);
        $id=json_decode($input['contract'],true)['grantId'];
        $this->postJson('/shares/v1/grants',$input)->assertCreated();
        $command=json_encode(['version'=>1,'grantId'=>$id,'operationId'=>(string)Str::uuid()]);
        $revoke=['command'=>$command,
            'signature'=>$this->signature('owner',"pb3.photo-revoke.v1\n".$command)];
        $this->postJson('/shares/v1/grants/'.$id.'/revoke',$revoke)
            ->assertOk()->assertJsonPath('state','revoked');
        $this->postJson('/shares/v1/grants/'.$id.'/revoke',$revoke)->assertOk();

        $this->become('recipient');
        $this->getJson('/shares/v1/grants/'.$id)->assertGone();
        $this->get('/shares/v1/grants/'.$id.'/objects/'.$this->assets[0]['assetId'])
            ->assertGone();
        $this->assertDatabaseHas('photo_records',['id'=>$this->photoId,'state'=>'active']);
    }

    public function test_grant_denies_key_substitution_bad_signature_and_expired_photo():void
    {
        $keyDigest=$this->publishRecipientKey();
        $this->become('owner');
        $valid=$this->contract($keyDigest);
        $bad=$valid;
        $bad['signature']=P::encode(random_bytes(64));
        $this->postJson('/shares/v1/grants',$bad)->assertUnauthorized();
        $contract=$this->contract(str_repeat('f',64));
        $this->postJson('/shares/v1/grants',$contract)->assertConflict();
        $this->postJson('/shares/v1/grants',$valid)->assertCreated();
        $id=json_decode($valid['contract'],true)['grantId'];

        DB::table('photo_records')->where('id',$this->photoId)
            ->update(['expires_at'=>now()->subSecond()->getTimestampMs()]);
        $this->become('recipient');
        $this->getJson('/shares/v1/grants/'.$id)->assertGone();
        $this->getJson('/shares/v1/received')->assertJsonPath('items',[]);
    }
    public function test_p1_recipient_revalidates_signed_grant_and_current_exchange_key_on_every_read():void
    {
        $digest=$this->publishRecipientKey();
        $this->become('owner');
        $input=$this->contract($digest);
        $id=json_decode($input['contract'],true,32,JSON_THROW_ON_ERROR)['grantId'];
        $this->postJson('/shares/v1/grants',$input)->assertCreated();
        $this->become('recipient');
        $detail='/shares/v1/grants/'.$id;
        $asset=$detail.'/objects/'.$this->assets[0]['assetId'];
        $this->getJson($detail)->assertOk();
        $this->get($asset)->assertOk();
        $this->getJson('/shares/v1/received')->assertJsonPath('items.0.grantId',$id);

        // All these mutations are synthetic inconsistent DB states. Normal
        // signed grant create cannot produce them. Fail CLOSED at read time.
        foreach([
            ['contract_json','{}'],
            ['contract_hash',str_repeat('f',64)],
            ['account_signature',P::encode(random_bytes(64))],
            ['recipient_key_digest',str_repeat('f',64)],
        ] as [$column,$tampered]){
            $original=DB::table('photo_access_grants')
                ->where('id',$id)->value($column);
            DB::table('photo_access_grants')->where('id',$id)
                ->update([$column=>$tampered]);
            $this->getJson($detail)->assertGone();
            $this->get($asset)->assertGone();
            $this->getJson('/shares/v1/received')->assertJsonPath('items',[]);
            DB::table('photo_access_grants')->where('id',$id)
                ->update([$column=>$original]);
        }
        $recipientId=$this->people['recipient']['id'];
        DB::table('account_exchange_keys')->where('account_id',$recipientId)
            ->update(['descriptor_hash'=>str_repeat('f',64)]);
        $this->getJson($detail)->assertGone();
        $this->get($asset)->assertGone();
        $this->getJson('/shares/v1/received')->assertJsonPath('items',[]);
        DB::table('account_exchange_keys')->where('account_id',$recipientId)
            ->update(['descriptor_hash'=>$digest]);
        $this->getJson($detail)->assertOk();
        $this->get($asset)->assertOk();
    }

    public function test_p1_recipient_denies_synthetic_archived_source_and_forged_grant_scope():void
    {
        $digest=$this->publishRecipientKey();
        $this->become('owner');
        $input=$this->contract($digest);
        $id=json_decode($input['contract'],true,32,JSON_THROW_ON_ERROR)['grantId'];
        $this->postJson('/shares/v1/grants',$input)->assertCreated();
        $archiveId=(string)Str::uuid();
        DB::table('browser_archive_entries_v1')->insert([
            'id'=>$archiveId,'account_id'=>$this->people['owner']['id'],
            'kind'=>'photo','asset_id'=>$this->photoId,
            'revision'=>1,'state'=>'archived',
            'asset_expires_at_ms'=>now()->addDay()->getTimestampMs(),
            'archive_until_ms'=>null,'media_type'=>null,'plain_bytes'=>null,
            'last_operation_id'=>(string)Str::uuid(),
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        $this->become('recipient');
        $this->getJson('/shares/v1/grants/'.$id)->assertGone();
        $this->getJson('/shares/v1/received')->assertJsonPath('items',[]);
        DB::table('browser_archive_entries_v1')->where('id',$archiveId)
            ->update(['state'=>'restored']);
        $this->getJson('/shares/v1/grants/'.$id)->assertOk();

        // Use a real FK-backed assignment. Otherwise SQLite correctly
        // rejects our synthetic invalid row before the read ACL can run.
        $assignmentId=$this->acceptedAssignment();
        // A personal v1 share may not silently acquire assignment scope.
        DB::table('photo_access_grants')->where('id',$id)
            ->update(['assignment_id'=>$assignmentId]);
        $this->getJson('/shares/v1/grants/'.$id)->assertGone();
        $this->getJson('/shares/v1/received')->assertJsonPath('items',[]);
    }


}
