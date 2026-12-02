<?php
declare(strict_types=1);
namespace Tests\Feature;

use App\Http\Controllers\PublicCardController;
use App\Http\Controllers\PrivateContentRevisionController;
use App\Identity\Protocol as P;
use App\PublicCard\PublicationPolicy;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Tests\TestCase;

final class PublicCardTest extends TestCase
{
    use RefreshDatabase;
    private mixed $private;
    private string $account,$device,$source,$token,$cipher;
    private array $contract;
    protected function setUp():void
    {
        parent::setUp();Storage::fake('ciphertext');
        $this->private=openssl_pkey_new(['private_key_type'=>OPENSSL_KEYTYPE_EC,'curve_name'=>'prime256v1']);
        $detail=openssl_pkey_get_details($this->private);
        $pub=P::encode(base64_decode(preg_replace('/-----[^-]+-----|\s+/','',$detail['key'])));
        $this->account=(string)Str::uuid();$this->device=(string)Str::uuid();$this->source=(string)Str::uuid();
        DB::table('identity_accounts')->insert(['id'=>$this->account,'operation_id'=>(string)Str::uuid(),
            'prepare_hash'=>str_repeat('a',64),'status'=>'ready','account_spki'=>$pub,
            'reserved_until'=>now()->addDay(),'created_at'=>now(),'updated_at'=>now()]);
        DB::table('identity_devices')->insert(['id'=>$this->device,'account_id'=>$this->account,
            'signing_spki'=>$pub,'created_at'=>now(),'updated_at'=>now()]);
        $sourceJson='{"version":1}';
        DB::table('photo_records')->insert(['id'=>$this->source,'account_id'=>$this->account,
            'device_id'=>$this->device,'operation_id'=>(string)Str::uuid(),'state'=>'active',
            'expires_at'=>now()->addDays(2)->getTimestampMs(),'contract_hash'=>hash('sha256',$sourceJson),
            'contract_json'=>$sourceJson,'signature'=>'test-source-not-public-signature','created_at'=>now(),'updated_at'=>now()]);
        $this->token=P::encode(random_bytes(32));$this->cipher=random_bytes(128);
        $this->contract=['version'=>1,'cardId'=>(string)Str::uuid(),'accountId'=>$this->account,
            'sourceKind'=>'photo','sourceId'=>$this->source,'sourceContractHash'=>hash('sha256',$sourceJson),
            'tokenHash'=>hash('sha256',$this->token),'expiresAt'=>now()->addHour()->getTimestampMs(),
            'bytes'=>strlen($this->cipher),'sha256'=>hash('sha256',$this->cipher),'iv'=>P::encode(random_bytes(12)),
            'width'=>1,'height'=>1,'allowDownload'=>false,'ownerEnvelope'=>['iv'=>P::encode(random_bytes(12)),'ciphertext'=>P::encode(random_bytes(128))]];
        $this->withSession(['identity_account'=>$this->account,'identity_device'=>$this->device,'identity_issued'=>time()]);
        $this->withHeader('Origin','https://localhost');
    }
    private function signature(string $text):string
    {
        openssl_sign($text,$der,$this->private,OPENSSL_ALGO_SHA256);$index=2;
        $integer=function()use(&$index,$der):string{
            self::assertSame(2,ord($der[$index++]));$n=ord($der[$index++]);
            $bytes=substr($der,$index,$n);$index+=$n;
            return str_pad(ltrim($bytes,"\0"),32,"\0",STR_PAD_LEFT);
        };
        return P::encode($integer().$integer());
    }
    private function reserve(?array $contract=null)
    {
        $json=json_encode($contract??$this->contract,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        return $this->postJson('/public-cards/v1/reserve',['contract'=>$json,
            'signature'=>$this->signature(PublicCardController::DOMAIN.$json)]);
    }
    private function upload(?string $bytes=null)
    {
        $body=$bytes??$this->cipher;
        return $this->call('PUT','/public-cards/v1/owned/'.$this->contract['cardId'].'/payload',[],[],[],
            ['CONTENT_TYPE'=>'application/octet-stream','CONTENT_LENGTH'=>(string)strlen($body),
                'HTTP_ORIGIN'=>'https://localhost','HTTP_ACCEPT'=>'application/json'],$body);
    }
    public function test_signed_reservation_upload_readback_and_lost_ack_retry():void
    {
        $this->reserve()->assertCreated();$this->reserve()->assertOk();
        $this->getJson('/public-cards/v1/'.$this->token)->assertNotFound();
        $this->upload()->assertOk();$this->upload()->assertOk();
        $read=$this->getJson('/public-cards/v1/'.$this->token)->assertOk();
        self::assertSame($this->cipher,P::b64($read->json('ciphertext')));
        $read->assertHeader('Cache-Control','no-store, private');
        $this->assertDatabaseCount('public_cards_v1',1);
        self::assertStringNotContainsString('key=',json_encode($read->json()));
    }
    public function test_revoke_is_idempotent_and_replay_cannot_republish():void
    {
        $this->reserve()->assertCreated();$this->upload()->assertOk();
        $body=['signature'=>$this->signature("pb3.public-card-revoke.v1\n".$this->contract['cardId'])];
        for($i=0;$i<2;$i++)$this->postJson('/public-cards/v1/owned/'.$this->contract['cardId'].'/revoke',$body)->assertOk();
        $this->getJson('/public-cards/v1/'.$this->token)->assertNotFound();
        $this->reserve()->assertStatus(410);$this->upload()->assertStatus(410);
    }
    public function test_expiry_and_source_deletion_deny_known_token():void
    {
        $this->reserve()->assertCreated();$this->upload()->assertOk();
        $url='/public-cards/v1/'.$this->token;
        $deadline=\Carbon\CarbonImmutable::createFromTimestampMs($this->contract['expiresAt']);
        $this->travelTo($deadline->subMillisecond());
        $this->getJson($url)->assertOk()->assertJsonStructure(['contract','ciphertext']);
        $this->travelTo($deadline);
        $this->getJson($url)->assertNotFound()->assertJsonMissingPath('ciphertext')
            ->assertJsonMissingPath('contract');
        $this->travelBack();DB::table('photo_records')->where('id',$this->source)->update(['state'=>'deleting']);
        $this->getJson('/public-cards/v1/'.$this->token)->assertNotFound();
    }
    public function test_foreign_sources_and_assignment_capture_are_not_personal_publication():void
    {
        $foreign=$this->contract;$foreign['accountId']=(string)Str::uuid();$this->reserve($foreign)->assertForbidden();
        DB::table('photo_records')->where('id',$this->source)->update(['contract_json'=>'{"version":2,"capture":{}}']);
        $this->reserve()->assertForbidden();
    }
    public function test_payload_tampering_ttl_escalation_origin_and_signature_fail_closed():void
    {
        $bad=$this->contract;$bad['expiresAt']=now()->addDays(3)->getTimestampMs();$this->reserve($bad)->assertUnprocessable();
        $bad=$this->contract;$bad['sourceContractHash']=str_repeat('b',64);$this->reserve($bad)->assertForbidden();
        $this->reserve()->assertCreated();$this->upload(str_repeat('x',128))->assertUnprocessable();
        $this->getJson('/public-cards/v1/'.$this->token)->assertNotFound();
        $this->withHeader('Origin','https://evil.invalid');$this->reserve()->assertForbidden();
    }
    public function test_signed_contract_mutation_and_token_collision_cannot_replace_object():void
    {
        $this->reserve()->assertCreated();
        $bad=$this->contract;$bad['allowDownload']=true;$this->reserve($bad)->assertConflict();
        $bad=$this->contract;$bad['cardId']=(string)Str::uuid();$this->reserve($bad)->assertConflict();
        $this->postJson('/public-cards/v1/reserve',['contract'=>json_encode($this->contract,JSON_UNESCAPED_SLASHES),
            'signature'=>P::encode(random_bytes(64))])->assertForbidden();
    }
    public function test_revoked_device_cannot_publish_or_revoke_and_unknown_tokens_reveal_nothing():void
    {
        DB::table('identity_devices')->where('id',$this->device)->update(['revoked_at'=>now()]);
        $this->reserve()->assertUnauthorized();
        $this->getJson('/public-cards/v1/'.P::encode(random_bytes(32)))->assertNotFound();
    }
    private function assignmentCapture():string
    {
        $id=(string)Str::uuid();
        $raw=json_encode([
            'version'=>1,'assignmentId'=>$id,'operationId'=>(string)Str::uuid(),
            'ownerAccountId'=>$this->account,'revision'=>1,'policyRevision'=>1,'state'=>'active',
            'startsAt'=>now()->subHour()->getTimestampMs(),'endsAt'=>null,
            'photoGoal'=>null,'allowedMedia'=>['photo'],
            'privateEnvelope'=>['version'=>1,'iv'=>P::encode(random_bytes(12)),
                'ciphertext'=>P::encode(random_bytes(128)),
                'wrappedKey'=>['iv'=>P::encode(random_bytes(12)),'ciphertext'=>P::encode(random_bytes(48))]],
        ],JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        $this->postJson('/assignments/v1',['contract'=>$raw,
            'signature'=>$this->signature("pb3.assignment.v1\n".$raw)])->assertCreated();
        $capture=json_encode(['version'=>2,'capture'=>['assignmentId'=>$id,'ownerAccountId'=>$this->account]]);
        $this->contract['sourceContractHash']=hash('sha256',$capture);
        DB::table('photo_records')->where('id',$this->source)->update([
            'contract_json'=>$capture,'contract_hash'=>$this->contract['sourceContractHash'],
        ]);
        return $id;
    }

    private function policy(string $kind,string $id,array $allowed,bool $enabled=true,
        int $rev=1,?string $previousHash=null)
    {
        $fields=array_fill_keys(PublicationPolicy::FIELDS,false);
        foreach($allowed as $field)$fields[$field]=true;
        $json=json_encode(['version'=>1,'kind'=>$kind,'subjectId'=>$id,'accountId'=>$this->account,
            'revision'=>$rev,'previousHash'=>$previousHash??str_repeat('0',64),
            'enabled'=>$enabled,'fields'=>$fields]);
        return $this->postJson('/public-cards/v1/policy/'.$kind.'/'.$id,[
            'contract'=>$json,'signature'=>$this->signature(PublicationPolicy::DOMAIN.$json),
        ]);
    }

    public function test_assignment_and_file_policies_both_limit_a_public_grant():void
    {
        $id=$this->assignmentCapture();
        $source='/public-cards/v1/source/photo/'.$this->source;
        $this->getJson($source)->assertOk()->assertJsonPath('enabled',false);
        $this->reserve()->assertForbidden();
        $this->policy('assignment',$id,['gps','description'])->assertOk();
        $hash=$this->getJson($source)->assertOk()->assertJsonPath('fields.gps',false)
            ->assertJsonPath('fields.description',true)->json('hash');
        $this->contract=array_replace($this->contract,['version'=>2,'policyHash'=>$hash,'fields'=>['gps']]);
        $this->reserve()->assertForbidden();
        $this->policy('photo',$this->source,['gps','description','tags'])->assertOk();
        $hash=$this->getJson($source)->assertOk()->assertJsonPath('fields.gps',true)
            ->assertJsonPath('fields.tags',false)->json('hash');
        $this->reserve()->assertForbidden(); // review predates the current file policy
        $this->contract['policyHash']=$hash;
        $this->reserve([...$this->contract,'fields'=>['tags']])->assertForbidden();
        $this->reserve()->assertCreated();
        $this->upload()->assertOk();
        $this->getJson('/public-cards/v1/'.$this->token)->assertOk();
        $previous=$this->getJson('/public-cards/v1/policy/assignment/'.$id)->json('policy.hash');
        $this->policy('assignment',$id,['description'],true,2,str_repeat('b',64))->assertConflict();
        $this->policy('assignment',$id,['description'],true,2,$previous)->assertOk();
        $this->getJson('/public-cards/v1/'.$this->token)->assertNotFound();
        $this->getJson('/public-cards/v1/owned/photo/'.$this->source)->assertOk()
            ->assertJsonPath('items.0.state','blocked');
    }

    public function test_legacy_submitted_photo_needs_owner_policy_and_author_consent(): void
    {
        $coordinator = (string) Str::uuid();
        $account = DB::table('identity_accounts')->where('id', $this->account)->first();
        DB::table('identity_accounts')->insert([
            'id'=>$coordinator,'operation_id'=>(string) Str::uuid(),
            'prepare_hash'=>str_repeat('b',64),'status'=>'ready','account_spki'=>$account->account_spki,
            'reserved_until'=>now()->addDay(),'created_at'=>now(),'updated_at'=>now(),
        ]);
        $assignment = (string) Str::uuid();
        DB::table('assignment_records_v1')->insert([
            'id'=>$assignment,'owner_account_id'=>$coordinator,'operation_id'=>(string) Str::uuid(),
            'contract_hash'=>str_repeat('a',64),'contract_json'=>'{}','owner_signature'=>'fixture',
            'private_envelope_json'=>'{}','starts_at'=>now()->subDay()->getTimestampMs(),
            'created_at'=>now()->subDay(),'updated_at'=>now()->subDay(),
        ]);
        $invite = (string) Str::uuid();
        $membership = [
            'id'=>$invite,'assignment_id'=>$assignment,'owner_account_id'=>$coordinator,
            'recipient_account_id'=>$this->account,'role'=>'contributor','state'=>'accepted',
            'recipient_key_digest'=>str_repeat('a',64),'contract_hash'=>str_repeat('b',64),
            'contract_json'=>'{}','owner_signature'=>'fixture',
            'expires_at'=>now()->addDay()->getTimestampMs(),'created_at'=>now(),'updated_at'=>now(),
        ];
        DB::table('assignment_invites_v1')->insert($membership);
        $grant = (string) Str::uuid();
        $grantExpires = $this->contract['expiresAt'] + 60_000;
        $grantRaw = json_encode([
            'version'=>1,'grantId'=>$grant,'photoId'=>$this->source,'ownerAccountId'=>$this->account,
            'recipientAccountId'=>$coordinator,'scope'=>'read','expiresAt'=>$grantExpires,
        ], JSON_THROW_ON_ERROR);
        DB::table('photo_access_grants')->insert([
            'id'=>$grant,'photo_id'=>$this->source,'owner_account_id'=>$this->account,
            'recipient_account_id'=>$coordinator,'recipient_key_digest'=>str_repeat('a',64),
            'expires_at'=>$grantExpires,'state'=>'active','contract_hash'=>hash('sha256',$grantRaw),
            'contract_json'=>$grantRaw,'account_signature'=>$this->signature("pb3.photo-grant.v1\n".$grantRaw),
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        $submission = (string) Str::uuid();
        $operation = (string) Str::uuid();
        $raw = json_encode([
            'version'=>1,'submissionId'=>$submission,'operationId'=>$operation,'assignmentId'=>$assignment,
            'contributorAccountId'=>$this->account,'photoId'=>$this->source,'photoGrantId'=>$grant,
            'policyRevision'=>1,'kind'=>'photo',
        ], JSON_THROW_ON_ERROR);
        DB::table('assignment_submissions_v1')->insert([
            'id'=>$submission,'assignment_id'=>$assignment,'contributor_account_id'=>$this->account,
            'photo_id'=>$this->source,'photo_grant_id'=>$grant,'operation_id'=>$operation,
            'contract_hash'=>hash('sha256',$raw),'contract_json'=>$raw,
            'contributor_signature'=>$this->signature("pb3.assignment-submit.v1\n".$raw),
            'policy_revision'=>1,'created_at'=>now(),
        ]);
        $source = '/public-cards/v1/source/photo/'.$this->source;
        $this->getJson($source)->assertOk()->assertJsonPath('submittedPhoto', true)
            ->assertJsonPath('assignmentReady', false)->assertJsonPath('enabled', false);
        $this->reserve()->assertForbidden();

        $policy = json_encode([
            'version'=>1,'kind'=>'assignment','subjectId'=>$assignment,'accountId'=>$coordinator,
            'revision'=>1,'previousHash'=>str_repeat('0',64),'enabled'=>true,
            'fields'=>array_replace(array_fill_keys(PublicationPolicy::FIELDS,false), ['description'=>true]),
        ], JSON_THROW_ON_ERROR);
        app(PublicationPolicy::class)->write('assignment', $assignment,
            (object) ['id'=>$coordinator,'account_spki'=>$account->account_spki],
            $policy, $this->signature(PublicationPolicy::DOMAIN.$policy));
        $this->contract = array_replace($this->contract, [
            'version'=>2,'policyHash'=>$this->getJson($source)->assertOk()->json('hash'),'fields'=>['description'],
        ]);
        $this->reserve(array_replace($this->contract, ['allowDownload'=>true]))->assertForbidden();
        $this->reserve(array_replace($this->contract, ['fields'=>['gps']]))->assertForbidden();
        $this->reserve(array_replace($this->contract, ['expiresAt'=>$grantExpires+1]))->assertForbidden();
        $this->reserve()->assertCreated();
        $this->upload()->assertOk();
        $url = '/public-cards/v1/'.$this->token;
        $this->getJson($url)->assertOk();

        $removalId = (string) Str::uuid();
        $removal = json_encode([
            'version'=>1,'action'=>'remove','operationId'=>$removalId,'assignmentId'=>$assignment,
            'inviteId'=>$invite,'ownerAccountId'=>$coordinator,'recipientAccountId'=>$this->account,
        ], JSON_THROW_ON_ERROR);
        DB::table('assignment_member_removals_v1')->insert([
            'operation_id'=>$removalId,'assignment_id'=>$assignment,'invite_id'=>$invite,
            'owner_account_id'=>$coordinator,'recipient_account_id'=>$this->account,
            'contract_hash'=>hash('sha256',$removal),'contract_json'=>$removal,
            'owner_signature'=>$this->signature("pb3.assignment-member-remove.v1\n".$removal),
            'created_at'=>now(),
        ]);
        // Even a stale accepted roster projection must not restore the link.
        $this->getJson($source)->assertGone();
        $this->getJson($url)->assertNotFound();
    }

    public function test_file_policy_changes_also_close_existing_links():void
    {
        $id=$this->assignmentCapture();
        $this->policy('assignment',$id,['description'])->assertOk();
        $hash=$this->getJson('/public-cards/v1/source/photo/'.$this->source)->json('hash');
        $this->contract=array_replace($this->contract,[
            'version'=>2,'policyHash'=>$hash,'fields'=>['description'],
        ]);
        $this->reserve()->assertCreated();
        $this->upload()->assertOk();
        $this->getJson('/public-cards/v1/'.$this->token)->assertOk();
        $this->policy('photo',$this->source,[],false)->assertOk();
        $this->getJson('/public-cards/v1/'.$this->token)->assertNotFound();
        $this->reserve()->assertForbidden();
    }

    public function test_private_photo_revision_closes_a_card_bound_to_old_details():void
    {
        $assignment=$this->assignmentCapture();
        $this->policy('assignment',$assignment,['description'])->assertOk();
        $source='/public-cards/v1/source/photo/'.$this->source;
        $hash=$this->getJson($source)->json('hash');
        $this->contract=array_replace($this->contract,[
            'version'=>2,'policyHash'=>$hash,'fields'=>['description'],
        ]);
        $this->reserve()->assertCreated();
        $this->upload()->assertOk();
        $route='/photos/v1/'.$this->source.'/details';
        $details=$this->getJson($route)->assertOk()->assertJsonPath('revision',null);
        $edit=[
            'version'=>1,'kind'=>'photo','id'=>$this->source,'accountId'=>$this->account,
            'baseHash'=>$details->json('baseHash'),'revision'=>1,
            'previousHash'=>str_repeat('0',64),'epoch'=>0,
            'ownerEnvelope'=>['iv'=>P::encode(random_bytes(12)),'ciphertext'=>P::encode(random_bytes(128))],
            'memberEnvelope'=>null,
        ];
        $body=function(array $values):array{
            $json=json_encode($values,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
            return ['contract'=>$json,
                'signature'=>$this->signature(PrivateContentRevisionController::DOMAIN."\n".$json)];
        };
        $wrong=$edit;$wrong['baseHash']=str_repeat('a',64);
        $this->postJson($route,$body($wrong))->assertConflict();
        $input=$body($edit);
        $receipt=$this->postJson($route,$input)->assertOk()->json('hash');
        $this->postJson($route,$input)->assertOk()->assertJsonPath('hash',$receipt);
        $this->getJson($route)->assertOk()->assertJsonPath('revision.hash',$receipt);
        $this->getJson('/public-cards/v1/'.$this->token)->assertNotFound();
        self::assertNotSame($hash,$this->getJson($source)->json('hash'));
        $edit['revision']=2;
        $this->postJson($route,$body($edit))->assertConflict();
        DB::table('assignment_records_v1')->where('id',$assignment)->update(['state'=>'finished']);
        $this->getJson($route)->assertOk()->assertJsonPath('editable',false);
        $edit['previousHash']=$receipt;
        $this->postJson($route,$body($edit))->assertConflict();
    }

    private function duringStorageRead(callable $change):void
    {
        $this->app->instance(\App\Storage\StorageAdapter::class,new class(
            $this->app->make(\App\Storage\StorageAdapter::class),$change,
        ) implements \App\Storage\StorageAdapter {
            private bool $changed=false;
            public function __construct(private $inner,private $change){}
            public function putStream(string $key,mixed $stream):bool{return $this->inner->putStream($key,$stream);}
            public function readStream(string $key):mixed{
                if(!$this->changed){$this->changed=true;($this->change)();}
                return $this->inner->readStream($key);
            }
            public function exists(string $key):bool{return $this->inner->exists($key);}
            public function size(string $key):int{return $this->inner->size($key);}
            public function delete(string $key):bool{return $this->inner->delete($key);}
        });
    }
    public function test_account_admission_change_during_storage_read_denies_public_response():void
    {
        $this->reserve()->assertCreated();$this->upload()->assertOk();
        $this->duringStorageRead(fn()=>DB::table('identity_accounts')
            ->where('id',$this->account)->update(['status'=>'reserved']));
        $this->getJson('/public-cards/v1/'.$this->token)->assertNotFound();
    }
    public function test_device_revocation_during_upload_readback_cannot_activate_publication():void
    {
        $this->reserve()->assertCreated();
        $this->duringStorageRead(fn()=>DB::table('identity_devices')
            ->where('id',$this->device)->update(['revoked_at'=>now()]));
        $this->upload()->assertUnauthorized();
        $this->assertDatabaseHas('public_cards_v1',['id'=>$this->contract['cardId'],'state'=>'pending']);
    }
}
