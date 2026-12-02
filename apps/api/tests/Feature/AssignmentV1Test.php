<?php
declare(strict_types=1);

namespace Tests\Feature;

use App\Identity\Protocol as P;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

final class AssignmentV1Test extends TestCase
{
    use RefreshDatabase;

    private array $people=[];
    private string $assignmentId;

    protected function setUp():void
    {
        parent::setUp();
        foreach(['owner','recipient','outsider'] as $role) $this->person($role);
        $this->assignmentId=(string)Str::uuid();
    }

    private function person(string $role):void
    {
        $priv=openssl_pkey_new([
            'private_key_type'=>OPENSSL_KEYTYPE_EC,'curve_name'=>'prime256v1',
        ]);
        $pub=openssl_pkey_get_details($priv)['key'];
        $spki=P::encode(base64_decode(preg_replace('/-----[^-]+-----|\s+/','',$pub)));
        $account=(string)Str::uuid();
        $device=(string)Str::uuid();
        $this->people[$role]=[
            'account'=>$account,'device'=>$device,'spki'=>$spki,'signer'=>$priv,
        ];
        DB::table('identity_accounts')->insert([
            'id'=>$account,'operation_id'=>(string)Str::uuid(),
            'status'=>'ready','prepare_hash'=>str_repeat('1',64),
            'reserved_until'=>now()->addDay(),'account_spki'=>$spki,
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        DB::table('identity_devices')->insert([
            'id'=>$device,'account_id'=>$account,'signing_spki'=>$spki,
            'created_at'=>now(),'updated_at'=>now(),
        ]);
    }

    private function as(string $role):void
    {
        $p=$this->people[$role];
        $this->withHeader('Origin','https://localhost')
            ->withSession(['identity_account'=>$p['account'],
                'identity_device'=>$p['device'],'identity_issued'=>time()]);
    }

    private function sign(string $role,string $domain,string $json):string
    {
        openssl_sign($domain."\n".$json,$der,$this->people[$role]['signer'],OPENSSL_ALGO_SHA256);
        $i=2;$pieces=[];
        for($j=0;$j<2;$j++){
            if(ord($der[$i++])!==2)throw new \RuntimeException('bad DER');
            $len=ord($der[$i++]);$part=substr($der,$i,$len);$i+=$len;
            $pieces[]=str_pad(ltrim($part,"\0"),32,"\0",STR_PAD_LEFT);
        }
        return P::encode(implode('',$pieces));
    }

    private function signed(string $role,string $domain,array $payload):array
    {
        $json=json_encode($payload,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        return ['contract'=>$json,'signature'=>$this->sign($role,$domain,$json)];
    }

    private function createAssignment(int $expectedTotal=1):void
    {
        $this->as('owner');
        $payload=[
            'version'=>1,'assignmentId'=>$this->assignmentId,
            'operationId'=>(string)Str::uuid(),
            'ownerAccountId'=>$this->people['owner']['account'],
            'revision'=>1,'policyRevision'=>1,'state'=>'active',
            'startsAt'=>now()->getTimestampMs(),'endsAt'=>null,
            'photoGoal'=>30,'allowedMedia'=>['photo'],
            'privateEnvelope'=>[
                'version'=>1,'iv'=>P::encode(random_bytes(12)),
                'ciphertext'=>P::encode(random_bytes(400)),
                'wrappedKey'=>[
                    'iv'=>P::encode(random_bytes(12)),
                    'ciphertext'=>P::encode(random_bytes(48)),
                ],
            ],
        ];
        $input=$this->signed('owner','pb3.assignment.v1',$payload);
        $this->postJson('/assignments/v1',$input)->assertCreated()
            ->assertJsonPath('assignmentId',$this->assignmentId);
        $this->postJson('/assignments/v1',$input)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_records_v1',$expectedTotal);
    }

    private function invite(string $role='contributor',string $who='recipient'):string
    {
        $this->as('owner');
        $recipient=$this->people[$who];
        $directoryHash=str_repeat('a',64);
        DB::table('account_exchange_keys')->insertOrIgnore([
            'account_id'=>$recipient['account'],
            'descriptor'=>'fixture','account_signature'=>'fixture',
            'sealed_private'=>'{}','descriptor_hash'=>$directoryHash,
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        $id=(string)Str::uuid();
        $payload=[
            'version'=>1,'inviteId'=>$id,'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'recipientAccountId'=>$recipient['account'],
            'recipientKeyDigest'=>$directoryHash,'role'=>$role,
            'expiresAt'=>now()->addDay()->getTimestampMs(),
            'envelope'=>[
                'ephemeralSpki'=>$this->people['owner']['spki'],
                'salt'=>P::encode(random_bytes(16)),
                'iv'=>P::encode(random_bytes(12)),
                'ciphertext'=>P::encode(random_bytes(48)),
            ],
        ];
        $input=$this->signed('owner','pb3.assignment-invite.v1',$payload);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/invites',$input)
            ->assertCreated()->assertJsonPath('inviteId',$id);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/invites',$input)
            ->assertOk()->assertJsonPath('unchanged',true);
        return $id;
    }

    private function accept(string $inviteId,string $who='recipient'):void
    {
        $this->as($who);
        $payload=[
            'version'=>1,'action'=>'accept','inviteId'=>$inviteId,
            'assignmentId'=>$this->assignmentId,
            'recipientAccountId'=>$this->people[$who]['account'],
            'operationId'=>(string)Str::uuid(),
        ];
        $input=$this->signed($who,'pb3.assignment-accept.v1',$payload);
        $url='/assignments/v1/'.$this->assignmentId.'/invites/'.$inviteId.'/accept';
        $this->postJson($url,$input)->assertOk()->assertJsonPath('state','accepted');
        $this->postJson($url,$input)->assertOk()->assertJsonPath('unchanged',true);
    }

    public function test_role_change_requires_new_consent_and_rejects_stale_acceptance():void
    {
        $this->createAssignment();$id=$this->invite();$this->accept($id);
        $i=DB::table('assignment_invites_v1')->where('id',$id)->first();
        $next=json_decode($i->contract_json,true,32,JSON_THROW_ON_ERROR);
        $next['role']='viewer';$next['envelope']['iv']=P::encode(random_bytes(12));
        $signed=$this->signed('owner','pb3.assignment-invite.v1',$next);
        $change=$this->signed('owner','pb3.assignment-member-role.v1',[
            'version'=>1,'operationId'=>(string)Str::uuid(),'assignmentId'=>$this->assignmentId,
            'inviteId'=>$id,'previousInviteHash'=>$i->contract_hash,
            'inviteContract'=>$signed['contract'],'inviteSignature'=>$signed['signature'],
        ]);
        $url='/assignments/v1/'.$this->assignmentId.'/invites/'.$id;
        $this->as('recipient');$this->postJson($url.'/role',$change)->assertUnauthorized();
        $this->as('owner');
        $this->postJson($url.'/role',$change)->assertOk()->assertJsonPath('state','pending');
        $this->postJson($url.'/role',$change)->assertOk()->assertJsonPath('unchanged',true);
        $this->as('recipient');
        $this->postJson($url.'/accept',['contract'=>$i->accepted_contract,'signature'=>$i->accepted_signature])->assertConflict();
        $consent=$this->signed('recipient','pb3.assignment-accept.v2',[
            'version'=>2,'action'=>'accept','inviteId'=>$id,'assignmentId'=>$this->assignmentId,
            'recipientAccountId'=>$i->recipient_account_id,'operationId'=>(string)Str::uuid(),
            'inviteContractHash'=>hash('sha256',$signed['contract']),
        ]);
        $this->postJson($url.'/accept',$consent)->assertOk()->assertJsonPath('state','accepted');
        $this->postJson($url.'/accept',$consent)->assertOk()->assertJsonPath('unchanged',true);
        $this->getJson('/assignments/v1/invites/received')->assertOk()->assertJsonPath('items.0.role','viewer');
        $asset=$this->mediaAndGrant('photo');
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/media-submissions',$this->signedP2PhotoSubmit($asset))->assertForbidden();
    }

    public function test_p2_owner_signed_member_removal_is_immutable_replayable_and_closes_live_membership():void
    {
        $this->createAssignment();
        $inviteId=$this->invite();
        $this->accept($inviteId);
        $url='/assignments/v1/'.$this->assignmentId
            .'/invites/'.$inviteId.'/remove';
        $payload=[
            'version'=>1,'action'=>'remove',
            'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,'inviteId'=>$inviteId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'recipientAccountId'=>$this->people['recipient']['account'],
        ];
        $proof=$this->signed('owner','pb3.assignment-member-remove.v1',$payload);
        $this->as('recipient');
        $this->postJson($url,$proof)->assertUnauthorized();
        $this->as('owner');
        $this->postJson($url,$proof)->assertOk()
            ->assertJsonPath('state','removed')
            ->assertJsonPath('unchanged',false);
        $this->assertDatabaseHas('assignment_invites_v1',[
            'id'=>$inviteId,'state'=>'removed',
        ]);
        $this->assertDatabaseCount('assignment_member_removals_v1',1);
        $this->getJson('/assignments/v1/'.$this->assignmentId.'/participants')
            ->assertOk()->assertJsonPath('items.0.state','removed')
            ->assertJsonPath('items.0.removalContract',$proof['contract'])
            ->assertJsonPath('items.0.removalSignature',$proof['signature']);
        $this->as('recipient');
        $this->getJson('/assignments/v1')->assertJsonPath('items',[]);
        $this->getJson('/assignments/v1/invites/received')
            ->assertJsonPath('items',[]);
        $notices='/assignments/v1/invites/removals';
        $this->getJson($notices)->assertOk()
            ->assertJsonCount(1,'items')
            ->assertJsonPath('items.0.inviteId',$inviteId)
            ->assertJsonPath('items.0.assignmentId',$this->assignmentId)
            ->assertJsonPath('items.0.ownerAccountId',$this->people['owner']['account'])
            ->assertJsonPath('items.0.recipientAccountId',$this->people['recipient']['account'])
            ->assertJsonPath('items.0.ownerAccountSpki',$this->people['owner']['spki'])
            ->assertJsonPath('items.0.removalContract',$proof['contract'])
            ->assertJsonPath('items.0.removalSignature',$proof['signature'])
            ->assertJsonPath('nextCursor',null);
        $this->getJson($notices.'?after=invalid')->assertUnprocessable();
        $this->as('outsider');
        $this->getJson($notices)->assertOk()->assertJsonPath('items',[]);
        $this->as('owner');
        $this->getJson($notices)->assertOk()->assertJsonPath('items',[]);
        $this->as('recipient');
        // An inconsistent mutable projection is NOT a new membership:
        // the immutable signed removal event permanently wins.
        DB::table('assignment_invites_v1')->where('id',$inviteId)
            ->update(['state'=>'accepted']);
        $this->getJson('/assignments/v1')->assertJsonPath('items',[]);
        $this->getJson('/assignments/v1/invites/received')
            ->assertJsonPath('items',[]);
        foreach(['/policy-history','/schedule-history',
            '/retention-history','/private-history'] as $suffix){
            $this->getJson('/assignments/v1/'.$this->assignmentId.$suffix)
                ->assertNotFound();
        }
        $acceptRecord=DB::table('assignment_invites_v1')
            ->where('id',$inviteId)->first();
        $this->postJson('/assignments/v1/'.$this->assignmentId
            .'/invites/'.$inviteId.'/accept',[
                'contract'=>$acceptRecord->accepted_contract,
                'signature'=>$acceptRecord->accepted_signature,
            ])->assertConflict();
        $this->as('owner');
        $this->postJson($url,$proof)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->assertDatabaseHas('assignment_invites_v1',[
            'id'=>$inviteId,'state'=>'removed',
        ]);
        $finish=$this->signedState('owner','finish',1);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/state',$finish)
            ->assertOk()->assertJsonPath('state','finished');
        $this->postJson($url,$proof)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->as('recipient');
        $this->getJson($notices)->assertOk()
            ->assertJsonPath('items.0.removalContract',$proof['contract']);
        $this->as('owner');
        $fork=$this->signed('owner','pb3.assignment-member-remove.v1',
            [...$payload,'operationId'=>(string)Str::uuid()]);
        $this->postJson($url,$fork)->assertConflict();
        $this->assertDatabaseCount('assignment_member_removals_v1',1);
    }

    public function test_reinvitation_requires_fresh_consent_and_closes_old_scoped_grants():void
    {
        $this->createAssignment();$oldId=$this->invite();$this->accept($oldId);
        $a='/assignments/v1/'.$this->assignmentId;
        $old=DB::table('assignment_invites_v1')->where('id',$oldId)->first();
        $scoped=$this->signedP2PhotoGrantFixture();
        $independent=$this->mediaAndGrant('photo');
        $this->as('owner');
        $remove=$this->signed('owner','pb3.assignment-member-remove.v1',[
            'version'=>1,'action'=>'remove','operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,'inviteId'=>$oldId,
            'ownerAccountId'=>$old->owner_account_id,'recipientAccountId'=>$old->recipient_account_id,
        ]);
        $this->postJson($a.'/invites/'.$oldId.'/remove',$remove)->assertOk();
        $new=json_decode($old->contract_json,true);$newId=(string)Str::uuid();
        $new['inviteId']=$newId;$new['role']='contributor';$new['envelope']['iv']=P::encode(random_bytes(12));
        $invite=$this->signed('owner','pb3.assignment-invite.v1',$new);
        $payload=['version'=>1,'operationId'=>(string)Str::uuid(),'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$old->owner_account_id,'recipientAccountId'=>$old->recipient_account_id,
            'previousInviteId'=>$oldId,'previousRemovalHash'=>hash('sha256',$remove['contract']),
            'newInviteId'=>$newId,'inviteContract'=>$invite['contract'],'inviteSignature'=>$invite['signature']];
        $proof=$this->signed('owner','pb3.assignment-reinvite.v1',$payload);
        $url=$a.'/invites/'.$oldId.'/reinvite';
        $this->postJson($a.'/invites',$invite)->assertConflict();
        $this->postJson($url,$this->signed('owner','pb3.assignment-reinvite.v1',[...$payload,'previousRemovalHash'=>str_repeat('f',64)]))->assertConflict();
        $this->as('recipient');$this->postJson($url,$proof)->assertUnauthorized();
        $this->as('owner');$this->postJson($url,$proof)->assertCreated()->assertJsonPath('inviteId',$newId);
        $this->postJson($url,$proof)->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseHas('media_recipient_grants_v1',['id'=>$scoped['grantId'],'state'=>'revoked']);
        $this->assertDatabaseHas('media_recipient_grants_v1',['id'=>$independent['grantId'],'state'=>'active']);
        $this->as('recipient');
        $this->getJson('/assignments/v1')->assertJsonPath('items',[]);
        $this->getJson('/assignments/v1/invites/received')->assertJsonPath('items.0.inviteId',$newId)
            ->assertJsonPath('items.0.reinviteChain.0.contract',$proof['contract']);
        $this->postJson($a.'/invites/'.$oldId.'/accept',['contract'=>$old->accepted_contract,'signature'=>$old->accepted_signature])->assertConflict();
        $consent=['version'=>1,'action'=>'accept','inviteId'=>$newId,'assignmentId'=>$this->assignmentId,
            'recipientAccountId'=>$old->recipient_account_id,'operationId'=>(string)Str::uuid()];
        $this->postJson($a.'/invites/'.$newId.'/accept',$this->signed('recipient','pb3.assignment-accept.v1',$consent))->assertConflict();
        $consent['version']=2;$consent['inviteContractHash']=hash('sha256',$invite['contract']);
        $this->postJson($a.'/invites/'.$newId.'/accept',$this->signed('recipient','pb3.assignment-accept.v2',$consent))->assertOk();
        $this->getJson('/assignments/v1')->assertJsonCount(1,'items');
        $this->getJson('/assignments/v1/invites/removals')->assertJsonPath('items.0.inviteId',$oldId);
        $this->as('owner');$this->postJson($a.'/invites/'.$oldId.'/remove',$remove)->assertOk();
        $this->assertDatabaseHas('assignment_invites_v1',['id'=>$newId,'state'=>'accepted']);
        $this->assertDatabaseHas('assignment_invites_v1',['id'=>$oldId,'state'=>'removed']);
        $this->assertDatabaseHas('media_recipient_grants_v1',['id'=>$scoped['grantId'],'state'=>'revoked']);
        // A signed grant never admitted during the old epoch must NOT
        // become valid merely because the same contributor has rejoined.
        $this->as('recipient');
        $oldGrant=DB::table('media_recipient_grants_v1')->where('id',$scoped['grantId'])->first();
        $g=json_decode($oldGrant->contract_json,true);$g['grantId']=(string)Str::uuid();
        $grant=$this->signed('recipient','pb3.media-grant.v2',$g);
        $grantUrl='/media-shares/v1/grants';
        DB::table('account_exchange_keys')->insertOrIgnore([
            'account_id'=>$old->owner_account_id,'descriptor'=>'fixture','account_signature'=>'fixture',
            'sealed_private'=>'{}','descriptor_hash'=>$g['recipientKeyDigest'],'created_at'=>now(),'updated_at'=>now(),
        ]);
        $this->postJson($grantUrl,$grant)->assertConflict();
        $bind=['version'=>1,'assignmentId'=>$this->assignmentId,'grantId'=>$g['grantId'],
            'grantHash'=>hash('sha256',$grant['contract']),'ownerAccountId'=>$g['ownerAccountId'],
            'recipientAccountId'=>$g['recipientAccountId'],
            'members'=>[['accountId'=>$old->recipient_account_id,'inviteId'=>$oldId,'inviteHash'=>$old->contract_hash]]];
        $stale=$this->signed('recipient','pb3.assignment-grant-membership.v1',$bind);
        $this->postJson($grantUrl,[...$grant,'membershipContract'=>$stale['contract'],'membershipSignature'=>$stale['signature']])->assertConflict();
        $bind['members'][0]['inviteId']=$newId;
        $bind['members'][0]['inviteHash']=hash('sha256',$invite['contract']);
        $current=$this->signed('recipient','pb3.assignment-grant-membership.v1',$bind);
        $this->postJson($grantUrl,[...$grant,'membershipContract'=>$current['contract'],'membershipSignature'=>$current['signature']])->assertCreated();
    }

    public function test_p2_pending_invitation_can_be_cancelled_with_signed_removal():void
    {
        $this->createAssignment();
        $inviteId=$this->invite();
        $payload=[
            'version'=>1,'action'=>'remove',
            'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,'inviteId'=>$inviteId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'recipientAccountId'=>$this->people['recipient']['account'],
        ];
        $proof=$this->signed('owner','pb3.assignment-member-remove.v1',$payload);
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId
            .'/invites/'.$inviteId.'/remove';
        $this->postJson($url,$proof)->assertOk()
            ->assertJsonPath('state','removed');
        $this->as('recipient');
        $this->getJson('/assignments/v1/invites/received')
            ->assertJsonPath('items',[]);
        $bad=$this->signed('recipient','pb3.assignment-accept.v1',[
            'version'=>1,'action'=>'accept','inviteId'=>$inviteId,
            'assignmentId'=>$this->assignmentId,
            'recipientAccountId'=>$this->people['recipient']['account'],
            'operationId'=>(string)Str::uuid(),
        ]);
        $this->postJson('/assignments/v1/'.$this->assignmentId
            .'/invites/'.$inviteId.'/accept',$bad)->assertConflict();
        $this->assertDatabaseCount('assignment_member_removals_v1',1);
    }

    public function test_p2_26_fifty_two_signed_assignments_and_received_invites_are_cursor_paged():void
    {
        $this->createAssignment();
        $firstInvite=$this->invite();
        $this->accept($firstInvite);
        $root=(array)DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $inv=(array)DB::table('assignment_invites_v1')
            ->where('id',$firstInvite)->first();
        // Generate independently signed, synthetic but FK-correct siblings
        // without consuming a real user's limited monthly creation quota.
        for($i=0;$i<51;$i++){
            $assignment=(string)Str::uuid();
            $op=(string)Str::uuid();
            $rootPayload=json_decode($root['contract_json'],true,32,JSON_THROW_ON_ERROR);
            $rootPayload['assignmentId']=$assignment;
            $rootPayload['operationId']=$op;
            $rootSigned=$this->signed('owner','pb3.assignment.v1',$rootPayload);
            DB::table('assignment_records_v1')->insert([
                ...$root,'id'=>$assignment,'operation_id'=>$op,
                'contract_json'=>$rootSigned['contract'],
                'contract_hash'=>hash('sha256',$rootSigned['contract']),
                'owner_signature'=>$rootSigned['signature'],
                'created_at'=>now(),'updated_at'=>now(),
            ]);
            $inviteId=(string)Str::uuid();
            $invitePayload=json_decode($inv['contract_json'],true,32,JSON_THROW_ON_ERROR);
            $invitePayload['inviteId']=$inviteId;
            $invitePayload['assignmentId']=$assignment;
            $signedInvite=$this->signed('owner','pb3.assignment-invite.v1',$invitePayload);
            $acceptedOp=(string)Str::uuid();
            $accept=$this->signed('recipient','pb3.assignment-accept.v1',[
                'version'=>1,'action'=>'accept','inviteId'=>$inviteId,
                'assignmentId'=>$assignment,
                'recipientAccountId'=>$this->people['recipient']['account'],
                'operationId'=>$acceptedOp,
            ]);
            DB::table('assignment_invites_v1')->insert([
                ...$inv,'id'=>$inviteId,'assignment_id'=>$assignment,
                'contract_json'=>$signedInvite['contract'],
                'owner_signature'=>$signedInvite['signature'],
                'contract_hash'=>hash('sha256',$signedInvite['contract']),
                'accepted_contract'=>$accept['contract'],
                'accepted_signature'=>$accept['signature'],
                'accepted_operation_id'=>$acceptedOp,
                'accepted_at'=>now(),'state'=>'accepted',
                'created_at'=>now(),'updated_at'=>now(),
            ]);
        }
        $this->as('recipient');
        $url='/assignments/v1/invites/received';
        $first=$this->getJson($url)->assertOk()
            ->assertJsonCount(50,'items')->json();
        $this->assertSame($first['items'][49]['inviteId'],$first['nextCursor']);
        $second=$this->getJson($url.'?after='.$first['nextCursor'])
            ->assertOk()->assertJsonCount(2,'items')->json();
        $this->assertNull($second['nextCursor']);
        $this->assertCount(52,array_unique(array_merge(
            array_column($first['items'],'inviteId'),
            array_column($second['items'],'inviteId'),
        )));
        $this->getJson($url.'?after=broken-cursor')->assertUnprocessable();
        $this->getJson($url.'?after='.$second['items'][1]['inviteId'])
            ->assertOk()->assertJsonPath('items',[]);
        $overview='/assignments/v1';
        $page1=$this->getJson($overview)->assertOk()
            ->assertJsonCount(50,'items')->json();
        $page2=$this->getJson($overview.'?after='.$page1['nextCursor'])
            ->assertOk()->assertJsonCount(2,'items')->json();
        $this->assertNull($page2['nextCursor']);
        $this->as('outsider');
        $this->getJson($url)->assertOk()->assertJsonPath('items',[]);
        $this->getJson($overview)->assertOk()->assertJsonPath('items',[]);
    }

    private function signedState(string $role,string $action,int $from,
        ?string $operationId=null):array
    {
        $this->as($role);
        $json=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->value('contract_json');
        $payload=[
            'version'=>1,
            'operationId'=>$operationId??(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people[$role]['account'],
            'policyHash'=>hash('sha256',$json),
            'policyRevision'=>1,
            'fromRevision'=>$from,'toRevision'=>$from+1,
            'action'=>$action,
            'state'=>$action==='finish'?'finished':'active',
        ];
        return $this->signed($role,'pb3.assignment-state.v1',$payload);
    }

    private function signedSchedule(int $from,int $start,?int $end,
        bool $before,bool $after,?string $operationId=null):array
    {
        $row=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        return $this->signed('owner','pb3.assignment-schedule.v1',[
            'version'=>1,'operationId'=>$operationId??(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'rootPolicyHash'=>hash('sha256',$row->contract_json),
            'previousScheduleHash'=>hash('sha256',
                $row->latest_schedule_contract??$row->contract_json),
            'fromScheduleRevision'=>$from,'toScheduleRevision'=>$from+1,
            'startsAt'=>$start,'endsAt'=>$end,
            'blockBeforeStart'=>$before,'blockAfterEnd'=>$after,
        ]);
    }


    private function signedRetention(
        int $from,?int $files,?int $assignment,
        bool $deleteOriginals=false,?string $operationId=null
    ):array
    {
        $a=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        return $this->signed('owner','pb3.assignment-retention.v1',[
            'version'=>1,'operationId'=>$operationId??(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'rootPolicyHash'=>hash('sha256',$a->contract_json),
            'previousRetentionHash'=>hash('sha256',
                $a->latest_retention_contract??$a->contract_json),
            'fromRetentionRevision'=>$from,
            'toRetentionRevision'=>$from+1,
            'filesAccessUntil'=>$files,
            'assignmentAccessUntil'=>$assignment,
            'deleteOriginals'=>$deleteOriginals,
        ]);
    }

    private function signedPreviewCeiling(
        int $from=0,?string $previousHash=null,
        ?array $fields=null,?array $actions=null,
    ):array{
        $a=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        return $this->signed('owner','pb3.assignment-preview-ceiling.v1',[
            'version'=>1,'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'rootPolicyHash'=>$a->contract_hash,
            'fromRevision'=>$from,'toRevision'=>$from+1,
            'previousPolicyHash'=>$previousHash??str_repeat('0',64),
            'publication'=>'disabled',
            'fields'=>$fields??[
                'description'=>false,'capturedAt'=>false,
                'updatedAt'=>false,'tags'=>false,'authorTeam'=>false,
                'gps'=>false,'metadata'=>false,
            ],
            'actions'=>$actions??[
                'view'=>false,'copy'=>false,'download'=>false,'share'=>false,
            ],
            'expiresAt'=>now()->addDays(2)->getTimestampMs(),
        ]);
    }

    public function test_assignment_preview_ceiling_signed_immutable_private_and_independent_of_capture_rules():void
    {
        $this->createAssignment();
        $url='/assignments/v1/'.$this->assignmentId.'/preview-ceiling';
        $this->getJson($url)->assertNotFound();
        $draft=$this->signedPreviewCeiling();
        $this->postJson($url,$draft)->assertCreated()
            ->assertJsonPath('revision',1)
            ->assertJsonPath('published',false)
            ->assertJsonPath('unchanged',false);
        $this->postJson($url,$draft)->assertOk()
            ->assertJsonPath('unchanged',true);
        $v=$this->getJson($url)->assertOk()
            ->assertJsonPath('contract',$draft['contract'])
            ->assertJsonPath('published',false)
            ->assertJsonMissingPath('publicUrl')
            ->assertJsonMissingPath('envelope')
            ->assertJsonMissingPath('mediaId');
        $hash=hash('sha256',$draft['contract']);
        $this->assertSame($hash,$v->json('policyHash'));

        $next=$this->signedPreviewCeiling(1,$hash,[
            'description'=>true,'capturedAt'=>false,
            'updatedAt'=>false,'tags'=>true,'authorTeam'=>false,
            'gps'=>false,'metadata'=>false,
        ]);
        $this->postJson($url,$next)->assertCreated()
            ->assertJsonPath('revision',2);
        $this->getJson($url)->assertOk()
            ->assertJsonPath('revision',2)
            ->assertJsonPath('contract',$next['contract']);
        $this->assertDatabaseCount('assignment_preview_ceiling_events_v1',2);
        $this->assertDatabaseCount('media_recipient_grants_v1',0);
        $this->assertDatabaseHas('assignment_preview_ceilings_v1',[
            'assignment_id'=>$this->assignmentId,
            'owner_account_id'=>$this->people['owner']['account'],
            'revision'=>2,
        ]);
        $this->as('recipient');
        $this->getJson($url)->assertNotFound();
        $this->postJson($url,$draft)->assertNotFound();
        $this->as('outsider');
        $this->getJson($url)->assertNotFound();
    }

    public function test_assignment_preview_ceiling_rejects_public_scope_forgery_and_revision_forks():void
    {
        $this->createAssignment();
        $url='/assignments/v1/'.$this->assignmentId.'/preview-ceiling';
        $input=$this->signedPreviewCeiling();
        $base=json_decode($input['contract'],true);
        foreach([
            [...$base,'publication'=>'public'],
            [...$base,'publication'=>'published'],
            [...$base,'actions'=>[...$base['actions'],'view'=>true]],
            [...$base,'actions'=>[...$base['actions'],'copy'=>true]],
            [...$base,'actions'=>[...$base['actions'],'download'=>true]],
            [...$base,'actions'=>[...$base['actions'],'share'=>true]],
            [...$base,'actions'=>[...$base['actions'],'original'=>true]],
            [...$base,'fields'=>[...$base['fields'],'gps'=>'true']],
            [...$base,'fields'=>[...$base['fields'],'privateKey'=>true]],
            [...$base,'ownerAccountId'=>$this->people['recipient']['account']],
            [...$base,'assignmentId'=>(string)Str::uuid()],
            [...$base,'rootPolicyHash'=>str_repeat('e',64)],
            [...$base,'expiresAt'=>0],
            [...$base,'previousPolicyHash'=>'wrong'],
        ] as $changed){
            $changed['operationId']=(string)Str::uuid();
            $response=$this->postJson($url,$this->signed(
                'owner','pb3.assignment-preview-ceiling.v1',$changed));
            $this->assertContains($response->status(),[403,404,409,410,422]);
        }
        $this->assertDatabaseCount('assignment_preview_ceiling_events_v1',0);
        $this->postJson($url,[
            'contract'=>$input['contract'],
            'signature'=>P::encode(random_bytes(64)),
        ])->assertUnauthorized();
        $this->postJson($url,$input)->assertCreated();
        $this->postJson($url,$this->signedPreviewCeiling())
            ->assertConflict();
        $conflict=json_decode($input['contract'],true);
        $conflict['fields']['gps']=true;
        $this->postJson($url,$this->signed(
            'owner','pb3.assignment-preview-ceiling.v1',$conflict))
            ->assertConflict();
        $this->assertDatabaseCount('assignment_preview_ceiling_events_v1',1);
    }

    public function test_assignment_preview_ceiling_detects_event_tamper_retention_expiry_and_rollback():void
    {
        $this->createAssignment();
        $url='/assignments/v1/'.$this->assignmentId.'/preview-ceiling';
        $this->postJson($url,$this->signedPreviewCeiling())->assertCreated();
        $migration=require database_path(
            'migrations/2026_11_11_000006_create_assignment_preview_ceiling_v1.php');
        try{
            $migration->down();
            $this->fail('Signed preview history must survive rollback.');
        }catch(\RuntimeException $e){
            $this->assertSame('pb3.assignment_preview.rollback_forbidden',
                $e->getMessage());
        }
        $event=DB::table('assignment_preview_ceiling_events_v1')->first();
        DB::table('assignment_preview_ceiling_events_v1')
            ->where('operation_id',$event->operation_id)
            ->update(['contract_hash'=>str_repeat('f',64)]);
        $this->getJson($url)->assertConflict();
        DB::table('assignment_preview_ceiling_events_v1')
            ->where('operation_id',$event->operation_id)
            ->update(['contract_hash'=>$event->contract_hash]);
        $this->getJson($url)->assertOk();
        $row=DB::table('assignment_preview_ceilings_v1')->first();
        DB::table('assignment_preview_ceilings_v1')
            ->where('assignment_id',$this->assignmentId)
            ->update(['expires_at_ms'=>$row->expires_at_ms+10000]);
        $this->getJson($url)->assertConflict();
        DB::table('assignment_preview_ceilings_v1')
            ->where('assignment_id',$this->assignmentId)
            ->update(['expires_at_ms'=>$row->expires_at_ms]);

        // An assignment can close access to its own preview without
        // deleting a contributor's original or granting public access.
        DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)
            ->update(['files_access_until'=>now()->subSecond()->getTimestampMs()]);
        $this->getJson($url)->assertGone();
        $this->postJson($url,$this->signedPreviewCeiling(1,
            hash('sha256',$event->contract_json)))->assertGone();
        $this->assertDatabaseCount('assignment_preview_ceiling_events_v1',1);
        $this->assertDatabaseCount('media_recipient_grants_v1',0);
    }

    public function test_owner_retention_v2_marks_only_eligible_owned_assets_after_deadline():void
    {
        $this->createAssignment();$this->accept($this->invite());$this->as('owner');
        $base='/assignments/v1/'.$this->assignmentId;
        $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $owner=$this->people['owner']['account'];
        $file=function()use($owner,$a,$base){
            $m=$this->mediaAndGrant('photo');
            DB::table('media_recipient_grants_v1')->where('id',$m['grantId'])->delete();
            DB::table('media_files_v1')->where('id',$m['id'])->update([
                'account_id'=>$owner,'device_id'=>$this->people['owner']['device'],
            ]);
            $claim=['version'=>1,'assignmentId'=>$a->id,'ownerAccountId'=>$owner,
                'source'=>'import','policyRevision'=>1,'policyHash'=>hash('sha256',$a->contract_json),
                'mediaId'=>$m['id'],'mediaContractHash'=>$m['hash'],'mediaType'=>'photo'];
            $this->postJson($base.'/owned-media',$this->signed('owner','pb3.assignment-owned-import.v1',$claim))->assertCreated();
            return $m;
        };
        $eligible=$file();$protected=$file();
        $participant=$this->mediaAndGrant('photo');
        DB::table('media_recipient_grants_v1')->insert([
            'id'=>(string)Str::uuid(),'media_id'=>$protected['id'],'owner_account_id'=>$owner,
            'recipient_account_id'=>$this->people['recipient']['account'],'recipient_key_digest'=>str_repeat('a',64),
            'media_contract_hash'=>$protected['hash'],'expires_at'=>now()->addDay()->getTimestampMs(),
            'state'=>'active','contract_hash'=>str_repeat('c',64),'contract_json'=>'{}','account_signature'=>'fixture',
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        $deadline=\App\Photo\PhotoSync::nowMs()+7200000;
        $p=json_decode($this->signedRetention(1,null,$deadline,true)['contract'],true);
        $p['version']=2;$signed=$this->signed('owner','pb3.assignment-retention.v2',$p);
        $this->postJson($base.'/retention',$signed)->assertConflict();
        config()->set('assignment_retention.enabled',true);
        config()->set('assignment_retention.owner_delete_enabled',true);
        config()->set('media_sync.cleanup_enabled',true);
        $this->postJson($base.'/retention',$signed)->assertOk();
        $this->postJson($base.'/retention',$signed)->assertOk()->assertJsonPath('unchanged',true);
        $lifecycle=app(\App\Assignments\AssignmentOwnedRetentionDeletion::class);
        $this->assertSame([],$lifecycle->dueIds(100));
        $this->travelTo(now()->addHours(2)->addSeconds(1));
        $this->as('owner');
        $this->assertContains($eligible['id'],$lifecycle->dueIds(100));
        $this->assertNotContains($participant['id'],$lifecycle->dueIds(100));
        $this->assertSame('marked',$lifecycle->mark($eligible['id']));
        $this->assertSame('preserved_dependencies',$lifecycle->mark($protected['id']));
        $this->assertSame('absent',$lifecycle->mark($eligible['id']));
        $this->assertDatabaseHas('media_files_v1',['id'=>$eligible['id'],'state'=>'deleting']);
        $this->assertDatabaseHas('media_tombstones_v1',['media_id'=>$eligible['id']]);
        foreach([$protected,$participant] as $m){
            $this->assertDatabaseHas('media_files_v1',['id'=>$m['id'],'state'=>'active']);
            $this->assertDatabaseMissing('media_tombstones_v1',['media_id'=>$m['id']]);
        }
        $this->assertSame([],$lifecycle->dueIds(100));
        $this->getJson($base.'/retention-status')->assertOk()
            ->assertJsonPath('physicalDeletionConfirmed',false)
            ->assertJsonPath('ownerDeletion.marked',1)
            ->assertJsonPath('ownerDeletion.preservedDependencies',1);
    }

    public function test_owner_retention_cancelled_intent_cannot_be_restored_by_projection_rollback():void
    {
        $this->createAssignment();$this->as('owner');
        config()->set('assignment_retention.enabled',true);
        config()->set('assignment_retention.owner_delete_enabled',true);
        config()->set('media_sync.cleanup_enabled',true);
        $base='/assignments/v1/'.$this->assignmentId;
        $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $owner=$this->people['owner']['account'];
        $m=$this->mediaAndGrant('photo');
        DB::table('media_recipient_grants_v1')->where('id',$m['grantId'])->delete();
        DB::table('media_files_v1')->where('id',$m['id'])->update([
            'account_id'=>$owner,'device_id'=>$this->people['owner']['device'],
        ]);
        $this->postJson($base.'/owned-media',$this->signed('owner','pb3.assignment-owned-import.v1',[
            'version'=>1,'assignmentId'=>$a->id,'ownerAccountId'=>$owner,'source'=>'import',
            'policyRevision'=>1,'policyHash'=>hash('sha256',$a->contract_json),
            'mediaId'=>$m['id'],'mediaContractHash'=>$m['hash'],'mediaType'=>'photo',
        ]))->assertCreated();
        $deadline=\App\Photo\PhotoSync::nowMs()+7200000;
        $p=json_decode($this->signedRetention(1,null,$deadline,true)['contract'],true);
        $p['version']=2;$signed=$this->signed('owner','pb3.assignment-retention.v2',$p);
        $this->postJson($base.'/retention',$signed)->assertOk();
        $this->postJson($base.'/retention',$this->signedRetention(2,null,$deadline))->assertOk();
        $this->travelTo(now()->addHours(2)->addSeconds(1));
        $lifecycle=app(\App\Assignments\AssignmentOwnedRetentionDeletion::class);
        $this->assertSame([],$lifecycle->dueIds(100));
        // Simulate rollback of only the mutable projection, not signed history.
        DB::table('assignment_records_v1')->where('id',$a->id)->update([
            'retention_revision'=>2,'latest_retention_contract'=>$signed['contract'],
            'latest_retention_signature'=>$signed['signature'],
        ]);
        $this->assertSame('unauthenticated',$lifecycle->mark($m['id']));
        $this->assertDatabaseHas('media_files_v1',['id'=>$m['id'],'state'=>'active']);
        $this->assertDatabaseMissing('media_tombstones_v1',['media_id'=>$m['id']]);
    }

    public function test_p1_21_retention_is_signed_and_replay_safe():void
    {
        $this->createAssignment();
        $base='/assignments/v1/'.$this->assignmentId;
        $url=$base.'/retention';
        $now=\App\Photo\PhotoSync::nowMs();
        $files=$now+3*86400000;
        $assignment=$now+5*86400000;

        $this->as('outsider');
        $this->getJson($base.'/retention-history')->assertNotFound();
        $this->getJson($base.'/retention-status')->assertNotFound();
        $this->as('recipient');
        $this->getJson($base.'/retention-history')->assertNotFound();

        $this->as('owner');
        $first=$this->signedRetention(1,$files,$assignment);
        $this->postJson($url,[
            'contract'=>$first['contract'],
            'signature'=>P::encode(random_bytes(64)),
        ])->assertUnauthorized();
        $this->postJson($url,$this->signedRetention(1,$files,$assignment,true))
            ->assertUnprocessable();
        $this->postJson($url,$this->signedRetention(1,$assignment,$files))
            ->assertUnprocessable();
        $this->postJson($url,$first)->assertOk()
            ->assertJsonPath('retentionRevision',2)
            ->assertJsonPath('unchanged',false);
        $this->postJson($url,$first)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->getJson('/assignments/v1')->assertOk()
            ->assertJsonPath('items.0.retentionRevision',2)
            ->assertJsonPath('items.0.filesAccessUntil',$files)
            ->assertJsonPath('items.0.assignmentAccessUntil',$assignment);
        $this->getJson($base.'/retention-history')->assertOk()
            ->assertJsonPath('retentionRevision',2)
            ->assertJsonCount(1,'events');

        $this->postJson($url,$this->signedRetention(1,$files+60000,$assignment))
            ->assertConflict();
        $second=$this->signedRetention(2,$files+60000,$assignment);
        $this->postJson($url,$second)->assertOk()
            ->assertJsonPath('retentionRevision',3);
        $this->postJson($url,$second)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->postJson($url,$first)->assertOk()
            ->assertJsonPath('retentionRevision',3)
            ->assertJsonPath('unchanged',true);
        $this->postJson($url,$this->signedRetention(3,$files+60000,$assignment))
            ->assertConflict(); // no-op
        $this->assertDatabaseCount('assignment_retention_events_v1',2);
        $this->assertDatabaseHas('assignment_records_v1',[
            'id'=>$this->assignmentId,'retention_revision'=>3,
        ]);

        $invite=$this->invite();
        $this->as('recipient');
        $this->getJson($base.'/retention-history')->assertNotFound();
        $this->accept($invite);
        $this->getJson($base.'/retention-history')->assertOk()
            ->assertJsonPath('retentionRevision',3)
            ->assertJsonCount(2,'events');
        $this->as('outsider');
        $this->getJson($base.'/retention-history')->assertNotFound();
    }

    public function test_p1_21_cutoffs_are_immediate_and_tombstones_never_delete_originals():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $photo=(string)Str::uuid();
        DB::table('photo_records')->insert([
            'id'=>$photo,
            'account_id'=>$this->people['recipient']['account'],
            'device_id'=>$this->people['recipient']['device'],
            'operation_id'=>(string)Str::uuid(),
            'state'=>'active',
            'expires_at'=>now()->addDays(30)->getTimestampMs(),
            'contract_hash'=>str_repeat('b',64),
            'contract_json'=>'{}','signature'=>'fixture',
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        $base='/assignments/v1/'.$this->assignmentId;
        $this->as('owner');
        $now=\App\Photo\PhotoSync::nowMs();
        $files=$now+3600000;
        $assignment=$now+7200000;
        $signed=$this->signedRetention(1,$files,$assignment);
        $this->postJson($base.'/retention',$signed)->assertOk();

        config()->set('assignment_retention.enabled',false);
        $this->artisan('pb3:assignment-retain')->assertExitCode(1);
        $this->assertDatabaseCount('assignment_retention_tombstones_v1',0);
        $this->travelTo(now()->addHours(1)->addSeconds(1));
        $this->as('owner');
        $this->getJson('/assignments/v1')->assertOk()->assertJsonCount(1,'items');
        $this->getJson($base.'/retention-status')->assertOk()
            ->assertJsonPath('filesAccessExpired',true)
            ->assertJsonPath('assignmentAccessExpired',false)
            ->assertJsonPath('physicalDeletionConfirmed',false);
        $this->postJson($base.'/retention',
            $this->signedRetention(2,$files+86400000,$assignment+86400000))
            ->assertConflict(); // expired association cannot resurrect
        $lifecycle=new \App\Assignments\AssignmentRetentionLifecycle();
        $this->assertContains($this->assignmentId,$lifecycle->dueIds(20));
        $first=$lifecycle->mark($this->assignmentId);
        $this->assertSame(['files'=>true,'assignment'=>false],$first);
        $this->assertNotContains($this->assignmentId,$lifecycle->dueIds(20));
        $this->assertDatabaseHas('assignment_retention_tombstones_v1',[
            'assignment_id'=>$this->assignmentId,
            'physical_status'=>'not_authorized',
        ]);
        $this->assertDatabaseHas('photo_records',[
            'id'=>$photo,'state'=>'active',
            'account_id'=>$this->people['recipient']['account'],
        ]);

        $this->travelTo(now()->addHours(1)->addSeconds(1));
        $this->getJson('/assignments/v1')->assertOk()->assertJsonCount(0,'items');
        $this->getJson($base.'/retention-status')->assertOk()
            ->assertJsonPath('assignmentAccessExpired',true)
            ->assertJsonPath('physicalDeletionConfirmed',false);
        $this->assertContains($this->assignmentId,$lifecycle->dueIds(20));
        $this->assertSame(['files'=>true,'assignment'=>true],
            $lifecycle->mark($this->assignmentId));
        $this->assertNotContains($this->assignmentId,$lifecycle->dueIds(20));
        $this->assertDatabaseCount('assignment_retention_tombstones_v1',1);
        $this->assertDatabaseHas('photo_records',['id'=>$photo,'state'=>'active']);
        $this->as('recipient');
        $this->getJson($base.'/retention-history')->assertNotFound();
    }

    public function test_p1_20_schedule_has_independent_owner_signed_revisions_and_admission():void
    {
        $this->createAssignment();
        $this->as('owner');
        $base='/assignments/v1/'.$this->assignmentId;
        $row=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $root=$row->contract_json;
        $originalStart=(int)$row->starts_at;
        $now=\App\Photo\PhotoSync::nowMs();
        $start=$now+86400000;
        $end=$start+86400000;
        $this->getJson('/assignments/v1')->assertOk()
            ->assertJsonPath('items.0.scheduleRevision',1)
            ->assertJsonPath('items.0.scheduleAmendmentContract',null);
        $first=$this->signedSchedule(1,$start,$end,true,true);
        $this->postJson($base.'/schedule',$first)->assertOk()
            ->assertJsonPath('scheduleRevision',2)
            ->assertJsonPath('unchanged',false);
        $this->postJson($base.'/schedule',$first)->assertOk()
            ->assertJsonPath('scheduleRevision',2)
            ->assertJsonPath('unchanged',true);
        $updated=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $this->assertSame($root,$updated->contract_json);
        $this->assertSame($originalStart,(int)$updated->starts_at);
        $this->assertSame(2,(int)$updated->schedule_revision);
        $this->assertFalse(\App\Assignments\AssignmentSchedule::permits($updated,$now));
        $this->assertTrue(\App\Assignments\AssignmentSchedule::permits($updated,$start));
        $this->assertFalse(\App\Assignments\AssignmentSchedule::permits($updated,$end));
        $this->getJson('/assignments/v1')->assertOk()
            ->assertJsonPath('items.0.startsAt',$originalStart)
            ->assertJsonPath('items.0.scheduleRevision',2)
            ->assertJsonPath('items.0.scheduleAmendmentContract',$first['contract']);
        $second=$this->signedSchedule(2,$start,$end,false,true);
        $this->postJson($base.'/schedule',$second)->assertOk()
            ->assertJsonPath('scheduleRevision',3);
        $updated=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $this->assertTrue(\App\Assignments\AssignmentSchedule::permits($updated,$now));
        $this->assertFalse(\App\Assignments\AssignmentSchedule::permits($updated,$end));
        $third=$this->signedSchedule(3,$start,$end,false,false);
        $this->postJson($base.'/schedule',$third)->assertOk()
            ->assertJsonPath('scheduleRevision',4);
        $updated=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $this->assertTrue(\App\Assignments\AssignmentSchedule::permits($updated,$end+3600000));
        $this->assertSame($root,$updated->contract_json);
        $this->getJson($base.'/schedule-history')->assertOk()
            ->assertJsonPath('scheduleRevision',4)
            ->assertJsonPath('rootPolicyHash',hash('sha256',$root))
            ->assertJsonCount(3,'events')
            ->assertJsonPath('events.2.contract',$third['contract'])
            ->assertJsonPath('events.2.signature',$third['signature']);
        $this->postJson($base.'/schedule',$first)->assertOk()
            ->assertJsonPath('unchanged',true)
            ->assertJsonPath('scheduleRevision',4);
        $this->assertDatabaseCount('assignment_schedule_events_v1',3);
        $this->assertDatabaseCount('assignment_records_v1',1);
        // Signed schedule events do not delete or retire media or the assignment.
        $this->assertSame('active',$updated->state);
    }

    public function test_p1_20_schedule_acl_replay_stale_signature_and_invalid_dates():void
    {
        $this->createAssignment();
        $url='/assignments/v1/'.$this->assignmentId.'/schedule';
        $history=$url.'-history';
        $now=\App\Photo\PhotoSync::nowMs();
        $start=$now+86400000;
        $this->as('outsider');
        $this->getJson($history)->assertNotFound();
        $this->as('recipient');
        $this->getJson($history)->assertNotFound();
        $this->as('owner');
        $first=$this->signedSchedule(1,$start,null,true,false);
        $this->postJson($url,[
            'contract'=>$first['contract'],'signature'=>\App\Identity\Protocol::encode(random_bytes(64)),
        ])->assertUnauthorized();
        $malformed=json_decode($first['contract'],true,32,JSON_THROW_ON_ERROR);
        $malformed['blockAfterEnd']=true; // illegal without an end date
        $this->postJson($url,$this->signed('owner','pb3.assignment-schedule.v1',$malformed))
            ->assertUnprocessable();
        $malformed['blockAfterEnd']=false;
        $malformed['endsAt']=$start; // strict end > start
        $this->postJson($url,$this->signed('owner','pb3.assignment-schedule.v1',$malformed))
            ->assertUnprocessable();
        $this->postJson($url,$first)->assertOk();
        $this->postJson($url,$this->signedSchedule(1,$start+120000,null,true,false))
            ->assertConflict();
        $this->as('owner');
        $next=$this->signedSchedule(2,$start+60000,null,true,false);
        $this->postJson($url,$next)->assertOk();
        $this->postJson($url,$first)->assertOk()
            ->assertJsonPath('scheduleRevision',3)->assertJsonPath('unchanged',true);
        $this->as('outsider');
        $this->getJson($history)->assertNotFound();
        $this->as('owner');
        $invite=$this->invite();
        $this->as('recipient');
        $this->getJson($history)->assertNotFound(); // pending is NOT membership
        $this->accept($invite);
        $this->getJson($history)->assertOk()
            ->assertJsonPath('scheduleRevision',3)
            ->assertJsonCount(2,'events');
        $this->getJson('/assignments/v1')->assertOk()
            ->assertJsonPath('items.0.scheduleRevision',3);
    }

    public function test_p1_20_real_photo_submission_is_gated_by_authoritative_schedule():void
    {
        $this->createAssignment();
        $invite=$this->invite();
        $this->accept($invite);
        $now=\App\Photo\PhotoSync::nowMs();
        $future=$now+86400000;
        $url='/assignments/v1/'.$this->assignmentId;
        $this->as('owner');
        $locked=$this->signedSchedule(1,$future,null,true,false);
        $this->postJson($url.'/schedule',$locked)->assertOk();

        // Real contributor grant + photo record, not a mocked policy helper.
        $contributor=$this->people['recipient']['account'];
        $owner=$this->people['owner']['account'];
        $makeSubmission=function()use($contributor,$owner):array{
            $photo=(string)Str::uuid();
            $grant=(string)Str::uuid();
            DB::table('photo_records')->insert([
                'id'=>$photo,'account_id'=>$contributor,
                'device_id'=>$this->people['recipient']['device'],
                'operation_id'=>(string)Str::uuid(),
                'state'=>'active','expires_at'=>now()->addDays(5)->getTimestampMs(),
                'contract_hash'=>str_repeat('b',64),'contract_json'=>'{}',
                'signature'=>'fixture','created_at'=>now(),'updated_at'=>now(),
            ]);
            DB::table('photo_access_grants')->insert([
                'id'=>$grant,'photo_id'=>$photo,'owner_account_id'=>$contributor,
                'recipient_account_id'=>$owner,
                'recipient_key_digest'=>str_repeat('a',64),
                'expires_at'=>now()->addDays(2)->getTimestampMs(),
                'state'=>'active','contract_hash'=>str_repeat('c',64),
                'contract_json'=>'{}','account_signature'=>'fixture',
                'created_at'=>now(),'updated_at'=>now(),
            ]);
            return $this->signed('recipient','pb3.assignment-submit.v1',[
                'version'=>1,'submissionId'=>(string)Str::uuid(),
                'operationId'=>(string)Str::uuid(),
                'assignmentId'=>$this->assignmentId,
                'contributorAccountId'=>$contributor,
                'photoId'=>$photo,'photoGrantId'=>$grant,
                'policyRevision'=>1,'kind'=>'photo',
            ]);
        };
        $first=$makeSubmission();
        $this->as('recipient');
        $this->postJson($url.'/submissions',$first)->assertConflict();
        $this->assertDatabaseCount('assignment_submissions_v1',0);
        $this->as('owner');
        $unlock=$this->signedSchedule(2,$future,null,false,false);
        $this->postJson($url.'/schedule',$unlock)->assertOk();
        $this->as('recipient');
        $this->postJson($url.'/submissions',$first)->assertCreated();
        $this->postJson($url.'/submissions',$first)->assertOk()
            ->assertJsonPath('unchanged',true);

        $second=$makeSubmission();
        $this->as('owner');
        $startPast=$now-2*86400000;
        $endPast=$now-86400000;
        $after=$this->signedSchedule(3,$startPast,$endPast,false,true);
        $this->postJson($url.'/schedule',$after)->assertOk();
        $this->as('recipient');
        $this->postJson($url.'/submissions',$second)->assertConflict();
        $this->assertDatabaseCount('assignment_submissions_v1',1);
        $this->as('owner');
        $open=$this->signedSchedule(4,$startPast,$endPast,false,false);
        $this->postJson($url.'/schedule',$open)->assertOk();
        $this->as('recipient');
        $this->postJson($url.'/submissions',$second)->assertCreated();
        $this->assertDatabaseCount('assignment_submissions_v1',2);
        $this->assertDatabaseCount('photo_records',2);
        $this->assertDatabaseCount('photo_access_grants',2);
    }

    public function test_r2_01_owner_state_transition_persists_exact_subsecond_receipt():void
    {
        $this->travelTo(now()->startOfSecond()->addMilliseconds(750));
        $expected=now()->getTimestampMs();
        $this->createAssignment();
        $finish=$this->signedState('owner','finish',1);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/state',$finish)
            ->assertOk()->assertJsonPath('state','finished');
        $event=DB::table('assignment_state_events_v1')
            ->where('assignment_id',$this->assignmentId)->first();
        $this->assertNotNull($event);
        $this->assertSame($expected,(int)$event->occurred_at_ms);
        $createdSecond=\Carbon\CarbonImmutable::parse($event->created_at,'UTC')
            ->getTimestampMs();
        $this->assertSame(750,$expected%1000);
        $this->assertSame($expected-750,$createdSecond);
        // A lost-ACK replay must preserve the original event receipt.
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/state',$finish)
            ->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_state_events_v1',1);
        $this->assertSame($expected,(int)DB::table('assignment_state_events_v1')
            ->where('assignment_id',$this->assignmentId)->value('occurred_at_ms'));
    }

    private function signedGoalPolicy(
        string $role,int $from,int|null $goal,string|null $previousHash=null,
        string|null $operationId=null
    ):array
    {
        $this->as($role);
        $original=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->value('contract_json');
        $latest=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->value('latest_policy_contract');
        return $this->signed($role,'pb3.assignment-policy.v1',[
            'version'=>1,'operationId'=>$operationId??(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people[$role]['account'],
            'rootPolicyHash'=>hash('sha256',$original),
            'previousPolicyHash'=>$previousHash??hash('sha256',$latest??$original),
            'fromPolicyRevision'=>$from,'toPolicyRevision'=>$from+1,
            'photoGoal'=>$goal,'allowedMedia'=>['photo'],
        ]);
    }

    private function signedCaptureRequirements(
        string $role,int $from,int|null $goal,
        bool $category,int $minDescription,bool $gps
    ):array
    {
        $this->as($role);
        $original=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->value('contract_json');
        $latest=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->value('latest_policy_contract');
        return $this->signed($role,'pb3.assignment-policy.v2',[
            'version'=>2,'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people[$role]['account'],
            'rootPolicyHash'=>hash('sha256',$original),
            'previousPolicyHash'=>hash('sha256',$latest??$original),
            'fromPolicyRevision'=>$from,'toPolicyRevision'=>$from+1,
            'photoGoal'=>$goal,'allowedMedia'=>['photo'],
            'requiredCategory'=>$category,
            'descriptionMinLength'=>$minDescription,
            'requiredGps'=>$gps,
        ]);
    }

    public function test_technical_request_limit_is_isolated_per_authenticated_account():void
    {
        // This operational limit is not the 3/month Free product entitlement.
        config()->set('operational_limits.assignments.requests_per_minute_per_account',3);
        $this->as('owner');
        for($n=0;$n<3;$n++)$this->getJson('/assignments/v1/usage')->assertOk();
        $this->getJson('/assignments/v1/usage')->assertStatus(429);
        $this->createAssignment(); // A saturated read budget still allows a signed write and replay.
        $this->postJson('/assignments/v1',[])->assertStatus(422);
        $this->postJson('/assignments/v1',[])->assertStatus(429);
        // A completed assignment journey must not block unrelated team setup.
        config()->set('operational_limits.teams.requests_per_minute_per_account',3);
        for($n=0;$n<3;$n++)$this->getJson('/teams/v1')->assertOk();
        $this->getJson('/teams/v1')->assertStatus(429);

        // Two legitimate accounts behind the same IP must have independent
        // technical quotas. No owner id may be accepted from request data.
        $this->as('recipient');
        $this->getJson('/assignments/v1/usage')
            ->assertOk()->assertJsonPath('used',0);
        $this->as('owner');
        $this->getJson('/assignments/v1/usage')->assertStatus(429);
    }

    public function test_free_assignment_monthly_quota_is_authoritative_and_idempotent():void
    {
        $limit=config('plans.plans.free.assignment_creations_per_month');
        $this->assertSame(3,$limit);
        $this->as('owner');
        $this->getJson('/assignments/v1/usage')
            ->assertOk()->assertJsonPath('planId','free')
            ->assertJsonPath('limit',3)
            ->assertJsonPath('remaining',3)
            ->assertJsonPath('used',0);

        $acceptedIds=[];
        for($i=1;$i<=3;$i++){
            $this->assignmentId=(string)Str::uuid();
            $this->createAssignment($i);
            $acceptedIds[]=$this->assignmentId;
            $this->getJson('/assignments/v1/usage')
                ->assertOk()->assertJsonPath('used',$i)
                ->assertJsonPath('remaining',3-$i);
        }

        $last=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $same=['contract'=>$last->contract_json,
            'signature'=>$last->owner_signature];
        // Retry signed operation after quota exhaustion: MUST ACK unchanged,
        // including the same full signed request rather than a new operation.
        $this->postJson('/assignments/v1',$same)
            ->assertOk()->assertJsonPath('unchanged',true);

        // Create a different valid signed operation: never count a new
        // record, even when a client reuses its prior encrypted envelope.
        $payload=json_decode($last->contract_json,true,32,JSON_THROW_ON_ERROR);
        $payload['assignmentId']=(string)Str::uuid();
        $payload['operationId']=(string)Str::uuid();
        $payload['startsAt']=now()->getTimestampMs();
        $other=$this->signed('owner','pb3.assignment.v1',$payload);
        $this->postJson('/assignments/v1',$other)->assertForbidden()
            ->assertJsonPath('error','assignment.monthly_quota_exceeded')
            ->assertJsonPath('limit',3);
        $this->assertDatabaseCount('assignment_records_v1',3);
        $this->assertDatabaseCount('assignment_creation_meter_v1',3);

        // Owner's draft or server-visible state cannot reset billing usage:
        // finished records are counted too; deleting is not an escape hatch.
        DB::table('assignment_records_v1')->where('id',$acceptedIds[0])
            ->update(['state'=>'finished']);
        $this->getJson('/assignments/v1/usage')
            ->assertJsonPath('used',3)->assertJsonPath('remaining',0);

        $this->as('outsider');
        $this->getJson('/assignments/v1/usage')
            ->assertJsonPath('used',0)->assertJsonPath('remaining',3);
        // Never expose another account's quota by an accountId query argument.
        $this->getJson('/assignments/v1/usage?accountId='.
            urlencode($this->people['owner']['account']))
            ->assertJsonPath('used',0);
    }

    public function test_quota_uses_server_utc_month_not_signed_capture_timestamp():void
    {
        $this->createAssignment();
        $url='/assignments/v1/usage';
        $this->getJson($url)->assertJsonPath('used',1);
        // A tampered/mutated live assignment timestamp cannot reset this
        // month's quota: ONLY the append-only creation meter is authoritative.
        DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)
            ->update(['created_at'=>now('UTC')->subMonth()->startOfMonth()]);
        $this->getJson($url)->assertJsonPath('used',1)
            ->assertJsonPath('remaining',2);
        // Direct test-fixture backdating represents a genuinely old creation
        // meter row. The current server UTC month must then exclude it.
        DB::table('assignment_creation_meter_v1')
            ->where('assignment_id',$this->assignmentId)
            ->update(['created_at'=>now('UTC')->subMonth()->startOfMonth()]);
        $this->getJson($url)->assertJsonPath('used',0)
            ->assertJsonPath('remaining',3);
        $this->assignmentId=(string)Str::uuid();
        $this->createAssignment(2);
        $this->getJson($url)->assertJsonPath('used',1)
            ->assertJsonPath('remaining',2);
    }

    public function test_verified_go_allows_paid_creations_and_deleted_items_do_not_refund_month():void
    {
        // The grace transition below must remain within the same UTC quota month.
        $this->travelTo(now('UTC')->startOfMonth()->addDays(10));
        $owner=$this->people['owner']['account'];
        $ledger=app(\App\Billing\EntitlementLedger::class);
        $ledger->current($owner);
        $start=\Carbon\CarbonImmutable::now('UTC')
            ->subMinutes(2)->startOfSecond();
        $end=\Carbon\CarbonImmutable::now('UTC')
            ->addDay()->startOfSecond();
        $ledger->advanceTrusted($owner,'go',1,
            hash('sha256','verified-go-assignments-test:'.$owner),
            'settlement_verified',$start,$end);

        $this->as('owner');
        $this->getJson('/assignments/v1/usage')
            ->assertOk()->assertJsonPath('planId','go')
            ->assertJsonPath('limit',30)
            ->assertJsonPath('remaining',30);
        $created=[];
        for($i=1;$i<=4;$i++){
            $this->assignmentId=(string)Str::uuid();
            $this->createAssignment($i);
            $created[]=$this->assignmentId;
        }
        $this->getJson('/assignments/v1/usage')
            ->assertJsonPath('planId','go')
            ->assertJsonPath('used',4)->assertJsonPath('remaining',26);
        $this->assertDatabaseCount('assignment_creation_meter_v1',4);

        $first=DB::table('assignment_records_v1')->where('id',$created[0])
            ->first(['contract_json','owner_signature']);
        DB::table('assignment_records_v1')->where('id',$created[0])->delete();
        $this->getJson('/assignments/v1/usage')
            ->assertJsonPath('used',4)->assertJsonPath('remaining',26);
        $this->assertDatabaseHas('assignment_creation_meter_v1',[
            'assignment_id'=>$created[0],'owner_account_id'=>$owner,
        ]);
        // A physically removed signed contract must NEVER be recreated from
        // the original operation even after deletion. Reject resurrection.
        $this->postJson('/assignments/v1',[
            'contract'=>$first->contract_json,
            'signature'=>$first->owner_signature,
        ])->assertGone();
        $this->assertDatabaseCount('assignment_records_v1',3);

        try{
            // Paid grace reverts to Free admission (3/month), but existing
            // signed records and the 4-entry meter remain intact.
            \Carbon\CarbonImmutable::setTestNow($end->addDay());
            $this->getJson('/assignments/v1/usage')
                ->assertJsonPath('planId','free')
                ->assertJsonPath('limit',3)
                ->assertJsonPath('used',4)
                ->assertJsonPath('remaining',0);
        }finally{
            \Carbon\CarbonImmutable::setTestNow();
        }
        $this->assertDatabaseCount('assignment_creation_meter_v1',4);
        $this->assertDatabaseCount('assignment_records_v1',3);
    }

    public function test_policy_history_is_signed_append_only_and_visible_only_after_consent():void
    {
        $this->createAssignment();
        $url='/assignments/v1/'.$this->assignmentId.'/policy-history';
        $root=DB::table('assignment_records_v1')->where('id',$this->assignmentId)
            ->value('contract_json');
        $this->as('owner');
        $this->getJson($url)->assertOk()
            ->assertJsonPath('assignmentId',$this->assignmentId)
            ->assertJsonPath('policyRevision',1)
            ->assertJsonPath('rootPolicyHash',hash('sha256',$root))
            ->assertJsonPath('events',[]);
        $this->as('outsider');
        $this->getJson($url)->assertNotFound();
        $this->as('recipient');
        $this->getJson($url)->assertNotFound();
        $invite=$this->invite();
        $this->as('recipient');
        $this->getJson($url)->assertNotFound();
        $first=$this->signedGoalPolicy('owner',1,45);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/policy',$first)
            ->assertOk();
        $second=$this->signedCaptureRequirements('owner',2,45,true,12,true);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/policy',$second)
            ->assertOk();
        $this->accept($invite);
        $this->getJson($url)->assertOk()
            ->assertJsonPath('policyRevision',3)
            ->assertJsonPath('rootPolicyHash',hash('sha256',$root))
            ->assertJsonCount(2,'events')
            ->assertJsonPath('events.0.contract',$first['contract'])
            ->assertJsonPath('events.0.signature',$first['signature'])
            ->assertJsonPath('events.0.fromPolicyRevision',1)
            ->assertJsonPath('events.0.toPolicyRevision',2)
            ->assertJsonPath('events.0.contractHash',hash('sha256',$first['contract']))
            ->assertJsonPath('events.1.contract',$second['contract'])
            ->assertJsonPath('events.1.signature',$second['signature'])
            ->assertJsonPath('events.1.toPolicyRevision',3);
        $payload=$this->getJson($url)->assertOk()->json();
        $this->assertIsInt($payload['events'][0]['occurredAtMs']);
        $this->assertGreaterThanOrEqual($payload['events'][0]['occurredAtMs'],
            $payload['events'][1]['occurredAtMs']);
        $this->assertArrayNotHasKey('privateEnvelope',$payload);
        $this->assertStringNotContainsString('latitude',json_encode($payload));
        $this->as('outsider');
        $this->getJson($url)->assertNotFound();
    }

    private function signedPrivateText(int $from=1,?array $envelope=null,
        ?string $operationId=null):array
    {
        $row=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $root=json_decode($row->private_envelope_json,true,16,JSON_THROW_ON_ERROR);
        $new=$envelope??$root;
        if($envelope===null){
            $new['iv']=P::encode(random_bytes(12));
            $new['ciphertext']=P::encode(random_bytes(420));
        }
        return $this->signed('owner','pb3.assignment-private.v2',[
            'version'=>2,'operationId'=>$operationId??(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'rootPrivateHash'=>hash('sha256',$row->private_envelope_json),
            'previousPrivateHash'=>hash('sha256',
                $row->latest_private_contract??$row->private_envelope_json),
            'fromPrivateRevision'=>$from,'toPrivateRevision'=>$from+1,
            'privateEnvelope'=>$new,
        ]);
    }

    public function test_p1_19_signed_private_text_preserves_root_invites_and_acl():void
    {
        $this->createAssignment();
        $base='/assignments/v1/'.$this->assignmentId;
        $this->as('owner');
        $root=$this->getJson('/assignments/v1')->assertOk()
            ->assertJsonPath('items.0.privateRevision',1)
            ->assertJsonPath('items.0.privateAmendmentContract',null)
            ->json('items.0.privateEnvelope');
        $this->as('outsider');
        $this->getJson($base.'/private-history')->assertNotFound();
        $this->postJson($base.'/private',$this->signed('outsider',
            'pb3.assignment-private.v2',['version'=>2]))->assertStatus(422);
        $this->as('owner');
        $new=$this->signedPrivateText();
        $this->postJson($base.'/private',$new)->assertOk()
            ->assertJsonPath('privateRevision',2)
            ->assertJsonPath('unchanged',false);
        $this->postJson($base.'/private',$new)->assertOk()
            ->assertJsonPath('privateRevision',2)
            ->assertJsonPath('unchanged',true); // lost ACK
        $this->assertDatabaseCount('assignment_private_events_v1',1);
        $ownerList=$this->getJson('/assignments/v1')->assertOk()
            ->assertJsonPath('items.0.privateRevision',2)
            ->assertJsonPath('items.0.privateAmendmentContract',$new['contract']);
        $this->assertSame($root,$ownerList->json('items.0.privateEnvelope'));
        $this->assertNotSame($root,$ownerList->json('items.0.privateAmendmentContract'));
        $this->assertStringNotContainsString('secret-title',$new['contract']);
        $this->getJson($base.'/private-history')->assertOk()
            ->assertJsonPath('privateRevision',2)
            ->assertJsonPath('events.0.contractHash',hash('sha256',$new['contract']))
            ->assertJsonCount(1,'events');
        $invite=$this->invite();
        $this->as('recipient');
        $this->getJson($base.'/private-history')->assertNotFound(); // pending is not ACL
        $this->accept($invite);
        $this->getJson($base.'/private-history')->assertOk()->assertJsonCount(1,'events');
        $this->getJson('/assignments/v1')->assertOk()
            ->assertJsonPath('items.0.privateRevision',2)
            ->assertJsonPath('items.0.privateAmendmentContract',$new['contract']);
        $this->as('owner');
        $second=$this->signedPrivateText(2);
        $this->postJson($base.'/private',$second)->assertOk()
            ->assertJsonPath('privateRevision',3);
        $this->getJson($base.'/private-history')->assertOk()->assertJsonCount(2,'events');
        $this->postJson($base.'/private',$new)->assertOk()
            ->assertJsonPath('privateRevision',3)
            ->assertJsonPath('unchanged',true); // historical ACK at current revision
        $this->assertDatabaseCount('assignment_private_events_v1',2);
        $this->assertDatabaseCount('assignment_records_v1',1);
    }

    public function test_p1_19_private_text_rejects_stale_forged_rotated_and_reused_nonce():void
    {
        $this->createAssignment();
        $base='/assignments/v1/'.$this->assignmentId.'/private';
        $this->as('owner');
        $row=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $root=json_decode($row->private_envelope_json,true,16,JSON_THROW_ON_ERROR);
        $reused=$this->signedPrivateText(1,$root);
        $this->postJson($base,$reused)->assertConflict(); // creation IV
        $rotated=$root;
        $rotated['iv']=P::encode(random_bytes(12));
        $rotated['wrappedKey']['ciphertext']=P::encode(random_bytes(48));
        $this->postJson($base,$this->signedPrivateText(1,$rotated))->assertConflict();
        $wrong=$this->signedPrivateText();
        $this->postJson($base,[
            'contract'=>$wrong['contract'],
            'signature'=>P::encode(random_bytes(64)),
        ])->assertUnauthorized();
        $bad=json_decode($wrong['contract'],true,32,JSON_THROW_ON_ERROR);
        $bad['plaintext']='do not persist';
        $this->postJson($base,$this->signed('owner','pb3.assignment-private.v2',$bad))
            ->assertUnprocessable();
        $first=$this->signedPrivateText();
        $this->postJson($base,$first)->assertOk()->assertJsonPath('privateRevision',2);
        $this->postJson($base,$this->signedPrivateText(1))->assertConflict();
        $old=json_decode($first['contract'],true,32,JSON_THROW_ON_ERROR);
        $this->postJson($base,$this->signedPrivateText(2,$old['privateEnvelope']))
            ->assertConflict(); // same IV with unchanged DEK
        $this->as('outsider');
        $this->postJson($base,$first)->assertUnauthorized();
        $this->as('owner');
        $this->postJson($base,$this->signedPrivateText(2))->assertOk();
        $this->postJson($base,$this->signedPrivateText(2))->assertConflict();
    }

    public function test_signed_v2_private_metadata_requirements_keep_original_goal_and_replay():void
    {
        $this->createAssignment();
        $path='/assignments/v1/'.$this->assignmentId.'/policy';
        $required=$this->signedCaptureRequirements('owner',1,30,true,12,true);
        $this->postJson($path,$required)->assertOk()
            ->assertJsonPath('policyRevision',2)->assertJsonPath('photoGoal',30);
        $this->postJson($path,$required)->assertOk()->assertJsonPath('unchanged',true);
        $this->getJson('/assignments/v1')->assertOk()
            ->assertJsonPath('items.0.policyRevision',2)
            ->assertJsonPath('items.0.policyAmendmentContract',$required['contract'])
            ->assertJsonPath('items.0.policyAmendmentSignature',$required['signature']);
        $this->assertDatabaseCount('assignment_policy_events_v1',1);
        $old=$this->signedGoalPolicy('owner',2,45);
        $this->postJson($path,$old)->assertConflict(); // no v2 -> v1 downgrade
        $same=$this->signedCaptureRequirements('owner',2,30,true,12,true);
        $this->postJson($path,$same)->assertConflict(); // no-op
        $change=$this->signedCaptureRequirements('owner',2,45,true,12,true);
        $this->postJson($path,$change)->assertOk()
            ->assertJsonPath('policyRevision',3)->assertJsonPath('photoGoal',45);
        $this->postJson($path,$required)->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_policy_events_v1',2);
        $stored=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $this->assertSame(30,json_decode($stored->contract_json,true)['photoGoal']);
        $this->assertSame(2,json_decode($stored->latest_policy_contract,true)['version']);
        $this->assertStringNotContainsString('41.647849',$stored->latest_policy_contract);
        $this->assertStringNotContainsString('private description',$stored->latest_policy_contract);
    }

    public function test_v2_requirements_reject_invalid_schema_forged_domain_and_min_length():void
    {
        $this->createAssignment();
        $path='/assignments/v1/'.$this->assignmentId.'/policy';
        $valid=$this->signedCaptureRequirements('owner',1,30,true,20,true);
        $body=json_decode($valid['contract'],true);
        foreach([-1,4001,1.5,'10'] as $bad){
            $invalid=$body;
            $invalid['descriptionMinLength']=$bad;
            $this->postJson($path,$this->signed('owner',
                'pb3.assignment-policy.v2',$invalid))->assertUnprocessable();
        }
        $invalid=$body;$invalid['requiredGps']='true';
        $this->postJson($path,$this->signed('owner',
            'pb3.assignment-policy.v2',$invalid))->assertUnprocessable();
        $invalid=$body;$invalid['allowedMedia']=['video'];
        $this->postJson($path,$this->signed('owner',
            'pb3.assignment-policy.v2',$invalid))->assertUnprocessable();
        $invalid=$body;$invalid['plainLocation']='41.6,41.7';
        $this->postJson($path,$this->signed('owner',
            'pb3.assignment-policy.v2',$invalid))->assertUnprocessable();
        $this->postJson($path,$this->signed('owner',
            'pb3.assignment-policy.v1',$body))->assertUnauthorized();
        $this->assertDatabaseCount('assignment_policy_events_v1',0);
    }

    public function test_owner_signed_goal_revisions_are_append_only_and_lost_ack_safe():void
    {
        $this->createAssignment();
        $this->invite();
        $first=$this->signedGoalPolicy('owner',1,45);
        $path='/assignments/v1/'.$this->assignmentId.'/policy';
        $this->postJson($path,$first)->assertOk()
            ->assertJsonPath('policyRevision',2)
            ->assertJsonPath('photoGoal',45)
            ->assertJsonPath('unchanged',false);
        $this->postJson($path,$first)->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_policy_events_v1',1);
        $this->getJson('/assignments/v1')->assertOk()
            ->assertJsonPath('items.0.photoGoal',45)
            ->assertJsonPath('items.0.policyRevision',2)
            ->assertJsonPath('items.0.policyAmendmentContract',$first['contract'])
            ->assertJsonPath('items.0.policyAmendmentSignature',$first['signature']);
        $record=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $this->assertSame(30,json_decode($record->contract_json,true)['photoGoal']);
        $second=$this->signedGoalPolicy('owner',2,null);
        $this->postJson($path,$second)->assertOk()
            ->assertJsonPath('policyRevision',3)->assertJsonPath('photoGoal',null);
        $this->postJson($path,$first)->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_policy_events_v1',2);
        // State revisions remain independent and anchored to the immutable root.
        $finish=$this->signedState('owner','finish',1);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/state',$finish)
            ->assertOk()->assertJsonPath('state','finished');
        $this->postJson($path,$second)->assertOk()->assertJsonPath('unchanged',true);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.policyRevision',3)
            ->assertJsonPath('items.0.revision',2)
            ->assertJsonPath('items.0.state','finished');
    }

    public function test_policy_change_rejects_forgery_stale_revision_cross_owner_and_noop():void
    {
        $this->createAssignment();
        $path='/assignments/v1/'.$this->assignmentId.'/policy';
        $wrong=$this->signedGoalPolicy('outsider',1,40);
        $this->postJson($path,$wrong)->assertNotFound();
        $tampered=$this->signedGoalPolicy('owner',1,40);
        $tampered['signature']=P::encode(random_bytes(64));
        $this->postJson($path,$tampered)->assertUnauthorized();
        $unchanged=$this->signedGoalPolicy('owner',1,30);
        $this->postJson($path,$unchanged)->assertConflict();
        $badPrevious=$this->signedGoalPolicy('owner',1,40,str_repeat('a',64));
        $this->postJson($path,$badPrevious)->assertConflict();
        $invalid=$this->signedGoalPolicy('owner',1,40);
        $payload=json_decode($invalid['contract'],true);
        $payload['allowedMedia']=['video'];
        $this->postJson($path,$this->signed('owner',
            'pb3.assignment-policy.v1',$payload))->assertUnprocessable();
        $first=$this->signedGoalPolicy('owner',1,40);
        $this->postJson($path,$first)->assertOk();
        $stale=$this->signedGoalPolicy('owner',1,50);
        $this->postJson($path,$stale)->assertConflict();
        $this->assertDatabaseCount('assignment_policy_events_v1',1);
        // No 1001st event: otherwise historical capture's bounded walk
        // would fail closed for every assignment photo after further edits.
        $overCapacity=$this->signedGoalPolicy('owner',1001,50);
        $this->postJson($path,$overCapacity)->assertUnprocessable();
        DB::table('assignment_records_v1')->where('id',$this->assignmentId)
            ->update(['ends_at'=>now()->subSecond()->getTimestampMs()]);
        $expiredEdit=$this->signedGoalPolicy('owner',2,50);
        $this->postJson($path,$expiredEdit)->assertConflict();
        DB::table('assignment_records_v1')->where('id',$this->assignmentId)
            ->update(['ends_at'=>null]);
        $finish=$this->signedState('owner','finish',1);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/state',$finish)
            ->assertOk();
        $later=$this->signedGoalPolicy('owner',2,50);
        $this->postJson($path,$later)->assertConflict();
        $this->assertDatabaseCount('assignment_policy_events_v1',1);
    }

    public function test_owner_finish_resume_are_signed_versioned_idempotent_and_keep_invites():void
    {
        $this->createAssignment();
        $inviteId=$this->invite();
        $this->accept($inviteId);
        $url='/assignments/v1/'.$this->assignmentId.'/state';
        $finish=$this->signedState('owner','finish',1);
        $this->postJson($url,$finish)->assertOk()
            ->assertJsonPath('state','finished')
            ->assertJsonPath('revision',2)
            ->assertJsonPath('unchanged',false);
        $this->postJson($url,$finish)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_state_events_v1',1);
        $this->assertDatabaseHas('assignment_records_v1',[
            'id'=>$this->assignmentId,'state'=>'finished','revision'=>2,
        ]);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.state','finished')
            ->assertJsonPath('items.0.revision',2)
            ->assertJsonPath('items.0.stateContract',$finish['contract'])
            ->assertJsonPath('items.0.stateSignature',$finish['signature']);
        $this->as('recipient');
        // Accepted member retains their key envelope and can verify a
        // signed finished state, but has no new capture authority.
        $this->getJson('/assignments/v1/invites/received')
            ->assertJsonPath('items.0.inviteId',$inviteId);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.state','finished');
        $resume=$this->signedState('owner','resume',2);
        $this->postJson($url,$resume)->assertOk()
            ->assertJsonPath('state','active')
            ->assertJsonPath('revision',3);
        $this->assertDatabaseCount('assignment_state_events_v1',2);
        $this->assertDatabaseHas('assignment_records_v1',[
            'id'=>$this->assignmentId,'state'=>'active','revision'=>3,
        ]);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.stateContract',$resume['contract'])
            ->assertJsonPath('items.0.stateSignature',$resume['signature']);
    }

    public function test_state_change_rejects_forgery_stale_revision_and_expired_resume():void
    {
        $this->createAssignment();
        $url='/assignments/v1/'.$this->assignmentId.'/state';
        $wrong=$this->signedState('outsider','finish',1);
        $this->postJson($url,$wrong)->assertNotFound();
        $finish=$this->signedState('owner','finish',1);
        $tampered=$finish;
        $tampered['signature']=P::encode(random_bytes(64));
        $this->postJson($url,$tampered)->assertUnauthorized();
        $this->postJson($url,$finish)->assertOk();
        $stale=$this->signedState('owner','finish',1);
        $this->postJson($url,$stale)->assertConflict();
        // A completed assignment cannot be reopened after its hard end date,
        // and a rejected command must not add to the append-only audit.
        DB::table('assignment_records_v1')->where('id',$this->assignmentId)
            ->update(['ends_at'=>now()->subMinute()->getTimestampMs()]);
        $resume=$this->signedState('owner','resume',2);
        $this->postJson($url,$resume)->assertConflict();
        $this->assertDatabaseCount('assignment_state_events_v1',1);
        $this->assertDatabaseHas('assignment_records_v1',[
            'id'=>$this->assignmentId,'state'=>'finished',
        ]);
    }

    public function test_lost_ack_invite_and_accept_replay_after_finish_and_expiry():void
    {
        $this->createAssignment();
        $inviteId=$this->invite();
        $this->accept($inviteId);
        $row=DB::table('assignment_invites_v1')->where('id',$inviteId)->first();
        $finish=$this->signedState('owner','finish',1);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/state',$finish)
            ->assertOk()->assertJsonPath('state','finished');

        // A previously committed invite remains idempotent when the owner
        // retries after finishing: a lost HTTP ACK must not create another row.
        $this->as('owner');
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/invites',[
            'contract'=>$row->contract_json,'signature'=>$row->owner_signature,
        ])->assertOk()->assertJsonPath('unchanged',true);

        // But a DIFFERENT signed invite is forbidden, even for that recipient.
        $newInvite=json_decode($row->contract_json,true,32,JSON_THROW_ON_ERROR);
        $newInvite['inviteId']=(string)Str::uuid();
        $different=$this->signed('owner','pb3.assignment-invite.v1',$newInvite);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/invites',$different)
            ->assertConflict();

        DB::table('assignment_invites_v1')->where('id',$inviteId)
            ->update(['expires_at'=>now()->subMinute()->getTimestampMs()]);
        $this->as('recipient');
        $this->postJson('/assignments/v1/'.$this->assignmentId
            .'/invites/'.$inviteId.'/accept',[
                'contract'=>$row->accepted_contract,
                'signature'=>$row->accepted_signature,
            ])->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_invites_v1',1);
        $this->assertDatabaseCount('assignment_state_events_v1',1);
    }

    public function test_assignment_creation_is_signed_private_and_owner_scoped():void
    {
        $this->createAssignment();
        $record=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.photoGoal',30)
            ->assertJsonPath('items.0.policyContract',$record->contract_json)
            ->assertJsonPath('items.0.policySignature',$record->owner_signature)
            ->assertJsonPath('items.0.ownerAccountSpki',$this->people['owner']['spki']);
        $editor='/assignments/v1/'.$this->assignmentId.'/editor';
        $this->getJson($editor)->assertOk()
            ->assertJsonCount(1,'items')
            ->assertJsonPath('items.0.assignmentId',$this->assignmentId)
            ->assertJsonPath('items.0.policyContract',$record->contract_json);
        // The client can independently authenticate the immutable signed
        // capture policy instead of relying on unsigned server flags.
        $this->assertTrue(P::verify($this->people['owner']['spki'],
            'pb3.assignment.v1'."\n".$record->contract_json,$record->owner_signature));
        $this->as('outsider');
        $this->getJson($editor)->assertNotFound();
        $this->getJson('/assignments/v1')->assertJsonPath('items',[]);
        $this->postJson('/assignments/v1',[
            'contract'=>'{}','signature'=>P::encode(random_bytes(64)),
        ])->assertStatus(422);
    }

    public function test_invitation_requires_signed_owner_and_recipient_consent():void
    {
        $this->createAssignment();
        $invite=$this->invite();
        $this->as('outsider');
        $this->getJson('/assignments/v1/invites/received')->assertJsonPath('items',[]);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/invites/'.$invite.'/accept',
            ['contract'=>'{}','signature'=>P::encode(random_bytes(64))])->assertStatus(422);
        $this->as('recipient');
        $this->getJson('/assignments/v1/invites/received')
            ->assertJsonPath('items.0.inviteId',$invite);
        $this->getJson('/assignments/v1')->assertJsonPath('items',[]);
        $this->accept($invite);
        $this->getJson('/assignments/v1/'.$this->assignmentId.'/editor')->assertNotFound();
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.assignmentId',$this->assignmentId)
            ->assertJsonPath('items.0.ownerAccountSpki',$this->people['owner']['spki'])
            ->assertJsonPath('items.0.policyRevision',1);
        // Invitation expiry governs acceptance only. After consent, the
        // participant must retain their sealed assignment-key envelope.
        DB::table('assignment_invites_v1')->where('id',$invite)
            ->update(['expires_at'=>now()->subMinute()->getTimestampMs()]);
        $this->getJson('/assignments/v1/invites/received')
            ->assertJsonPath('items.0.inviteId',$invite)
            ->assertJsonPath('items.0.state','accepted');
    }

    public function test_confirmed_receipt_count_is_not_capped_by_fifty_item_page():void
    {
        $this->createAssignment();
        $invite=$this->invite();
        $this->accept($invite);
        $owner=$this->people['owner']['account'];
        $contributor=$this->people['recipient']['account'];
        $device=$this->people['recipient']['device'];
        $ids=[];
        for($i=0;$i<51;$i++){
            $photo=(string)Str::uuid();
            $grant=(string)Str::uuid();
            $ids[]=$grant;
            DB::table('photo_records')->insert([
                'id'=>$photo,'account_id'=>$contributor,'device_id'=>$device,
                'operation_id'=>(string)Str::uuid(),
                'state'=>'active','expires_at'=>now()->addDay()->getTimestampMs(),
                'contract_hash'=>str_repeat('d',64),'contract_json'=>'{}',
                'signature'=>'fixture','created_at'=>now(),'updated_at'=>now(),
            ]);
            DB::table('photo_access_grants')->insert([
                'id'=>$grant,'photo_id'=>$photo,'owner_account_id'=>$contributor,
                'recipient_account_id'=>$owner,'recipient_key_digest'=>str_repeat('a',64),
                'expires_at'=>now()->addDay()->getTimestampMs(),
                'state'=>'active','contract_hash'=>str_repeat('c',64),
                'contract_json'=>'{}','account_signature'=>'fixture',
                'created_at'=>now(),'updated_at'=>now(),
            ]);
            DB::table('assignment_submissions_v1')->insert([
                'id'=>(string)Str::uuid(),
                'assignment_id'=>$this->assignmentId,
                'contributor_account_id'=>$contributor,'photo_id'=>$photo,
                'photo_grant_id'=>$grant,'operation_id'=>(string)Str::uuid(),
                'contract_hash'=>str_repeat('b',64),'contract_json'=>'{}',
                'contributor_signature'=>'fixture','policy_revision'=>1,
                'created_at'=>now(),
            ]);
        }
        // Goal=30 does not cap receipt count. List endpoint is limited to 50
        // rows, whereas the independent authenticated aggregate stays 51.
        $this->as('owner');
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.photoGoal',30)
            ->assertJsonPath('items.0.confirmedPhotoCount',51);
        $this->assertCount(50,$this->getJson('/assignments/v1/'
            .$this->assignmentId.'/submissions')->assertOk()->json('items'));
        $this->as('recipient');
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',51);
        DB::table('photo_access_grants')->where('id',$ids[0])
            ->update(['state'=>'revoked']);
        DB::table('photo_access_grants')->where('id',$ids[1])
            ->update(['expires_at'=>now()->subMinute()->getTimestampMs()]);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',49);
        $this->as('outsider');
        $this->getJson('/assignments/v1')->assertJsonPath('items',[]);
    }

    /**
     * Extra Fieldwork with the same owner: scoped grants must still be tied
     * to the exact assignment ID, not just to the same recipient account.
     */
    private function otherAssignmentForScope():string
    {
        $id=(string)Str::uuid();
        DB::table('assignment_records_v1')->insert([
            'id'=>$id,'owner_account_id'=>$this->people['owner']['account'],
            'operation_id'=>(string)Str::uuid(),
            'contract_hash'=>str_repeat('d',64),
            'contract_json'=>'{}','owner_signature'=>'fixture',
            'private_envelope_json'=>'{}',
            'state'=>'active','starts_at'=>now()->subHour()->getTimestampMs(),
            'ends_at'=>null,'created_at'=>now(),'updated_at'=>now(),
        ]);
        return $id;
    }

    public function test_submission_requires_contributor_signed_bind_and_active_photo_grant():void
    {
        $this->createAssignment();
        $invite=$this->invite();
        $this->accept($invite);
        $photo=(string)Str::uuid();
        $grant=(string)Str::uuid();
        $contributor=$this->people['recipient']['account'];
        $owner=$this->people['owner']['account'];
        DB::table('photo_records')->insert([
            'id'=>$photo,'account_id'=>$contributor,
            'device_id'=>$this->people['recipient']['device'],
            'operation_id'=>(string)Str::uuid(),
            'state'=>'active','expires_at'=>now()->addDay()->getTimestampMs(),
            'contract_hash'=>str_repeat('b',64),'contract_json'=>'{}',
            'signature'=>'fixture','created_at'=>now(),'updated_at'=>now(),
        ]);
        DB::table('photo_access_grants')->insert([
            'id'=>$grant,'photo_id'=>$photo,'owner_account_id'=>$contributor,
            'recipient_account_id'=>$owner,
            'recipient_key_digest'=>str_repeat('a',64),
            'expires_at'=>now()->addHour()->getTimestampMs(),
            'state'=>'active','contract_hash'=>str_repeat('c',64),
            'contract_json'=>'{}','account_signature'=>'fixture',
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        $c=[
            'version'=>1,'submissionId'=>(string)Str::uuid(),
            'operationId'=>(string)Str::uuid(),'assignmentId'=>$this->assignmentId,
            'contributorAccountId'=>$contributor,'photoId'=>$photo,
            'photoGrantId'=>$grant,'policyRevision'=>1,'kind'=>'photo',
        ];
        $input=$this->signed('recipient','pb3.assignment-submit.v1',$c);
        $this->as('outsider');
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/submissions',$input)
            ->assertUnauthorized(); // valid contract signature belongs to recipient
        $this->as('recipient');
        // A signed v2 capture for another assignment must not be laundered
        // through a valid photo grant into the current assignment.
        DB::table('photo_records')->where('id',$photo)->update([
            'contract_json'=>json_encode(['version'=>2,'capture'=>[
                'assignmentId'=>(string)Str::uuid(),
                'ownerAccountId'=>$owner,
                'policyRevision'=>1,
                'policyHash'=>hash('sha256','unrelated'),
                'capturedAt'=>now()->getTimestampMs(),
            ]],JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR),
        ]);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/submissions',$input)
            ->assertConflict();
        // A grant signed for another Fieldwork (even with the SAME owner)
        // cannot be re-used for this assignment.
        DB::table('photo_records')->where('id',$photo)->update([
            'contract_json'=>'{}',
        ]);
        $other=$this->otherAssignmentForScope();
        DB::table('photo_access_grants')->where('id',$grant)->update([
            'assignment_id'=>$other,
        ]);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/submissions',$input)
            ->assertForbidden();
        DB::table('photo_access_grants')->where('id',$grant)->update([
            'assignment_id'=>$this->assignmentId,
        ]);
        // Remove only the synthetic sibling fixture; indexed assignment
        // assertions below must still target the original signed assignment.
        DB::table('assignment_records_v1')->where('id',$other)->delete();
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/submissions',$input)
            ->assertCreated();
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/submissions',$input)
            ->assertOk()->assertJsonPath('unchanged',true);

        $this->as('owner');
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',1);
        $this->getJson('/assignments/v1/'.$this->assignmentId.'/submissions')
            ->assertJsonPath('items.0.photoId',$photo)
            ->assertJsonPath('items.0.contract',$input['contract'])
            ->assertJsonPath('items.0.signature',$input['signature'])
            ->assertJsonPath('items.0.contractHash',hash('sha256',$input['contract']))
            ->assertJsonPath('items.0.policyRevision',1);
        // A member is no longer accepted: both progress and P1 owner
        // receipt projection must stop at once, not just P2 MediaFile.
        $this->as('owner');
        DB::table('assignment_invites_v1')
            ->where('assignment_id',$this->assignmentId)
            ->where('recipient_account_id',$this->people['recipient']['account'])
            ->update(['state'=>'pending']);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',0);
        $this->getJson('/assignments/v1/'.$this->assignmentId.'/submissions')
            ->assertJsonPath('items',[]);
        // Historical signed receipt remains immutable and recoverable if
        // membership is later restored. No personal E2EE file is deleted.
        $this->assertDatabaseCount('assignment_submissions_v1',1);
        DB::table('assignment_invites_v1')
            ->where('assignment_id',$this->assignmentId)
            ->where('recipient_account_id',$this->people['recipient']['account'])
            ->update(['state'=>'accepted']);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',1);
        $this->getJson('/assignments/v1/'.$this->assignmentId.'/submissions')
            ->assertJsonCount(1,'items');
        $this->as('outsider');
        $this->getJson('/assignments/v1/'.$this->assignmentId.'/submissions')
            ->assertNotFound();

        // Removing the E2EE grant must not leave a bypass through assignments.
        DB::table('photo_access_grants')->where('id',$grant)->update(['state'=>'revoked']);
        $this->as('owner');
        $this->getJson('/assignments/v1/'.$this->assignmentId.'/submissions')
            ->assertJsonPath('items',[]);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',0);
        $this->assertDatabaseHas('photo_records',['id'=>$photo,'state'=>'active']);
        // An accepted submission may be retried after finish AND after its
        // separate E2EE grant is revoked. ACK must not reactivate the grant.
        $finish=$this->signedState('owner','finish',1);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/state',$finish)
            ->assertOk()->assertJsonPath('state','finished');
        $this->as('recipient');
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/submissions',$input)
            ->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_submissions_v1',1);
        $this->assertDatabaseHas('photo_access_grants',[
            'id'=>$grant,'state'=>'revoked',
        ]);
    }

    public function test_p1_owner_photo_submissions_paginate_beyond_fifty_with_scoped_cursor():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $contributor=$this->people['recipient']['account'];
        $owner=$this->people['owner']['account'];
        $device=$this->people['recipient']['device'];
        $expiry=now()->addDay()->getTimestampMs();
        $grantExpiry=now()->addHour()->getTimestampMs();
        $photos=[];$grants=[];$receipts=[];
        for($i=0;$i<52;$i++){
            $photo=(string)Str::uuid();
            $grant=(string)Str::uuid();
            $photos[]=[
                'id'=>$photo,'account_id'=>$contributor,'device_id'=>$device,
                'operation_id'=>(string)Str::uuid(),'state'=>'active',
                'expires_at'=>$expiry,'contract_hash'=>str_repeat('a',64),
                'contract_json'=>'{}','signature'=>'fixture',
                'created_at'=>now(),'updated_at'=>now(),
            ];
            $grants[]=[
                'id'=>$grant,'photo_id'=>$photo,'owner_account_id'=>$contributor,
                'recipient_account_id'=>$owner,
                'recipient_key_digest'=>str_repeat('b',64),
                'expires_at'=>$grantExpiry,'state'=>'active',
                'contract_hash'=>str_repeat('c',64),
                'contract_json'=>'{}','account_signature'=>'fixture',
                'created_at'=>now(),'updated_at'=>now(),
            ];
            $receipts[]=[
                'id'=>(string)Str::uuid(),'assignment_id'=>$this->assignmentId,
                'contributor_account_id'=>$contributor,'photo_id'=>$photo,
                'photo_grant_id'=>$grant,'operation_id'=>(string)Str::uuid(),
                'policy_revision'=>1,'contract_hash'=>str_repeat('d',64),
                'contract_json'=>'{}','contributor_signature'=>'fixture',
                'created_at'=>now(),
            ];
        }
        DB::table('photo_records')->insert($photos);
        DB::table('photo_access_grants')->insert($grants);
        DB::table('assignment_submissions_v1')->insert($receipts);
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId.'/submissions';
        $first=$this->getJson($url)->assertOk()
            ->assertJsonCount(50,'items')->json();
        $this->assertSame($first['items'][49]['submissionId'],
            $first['nextCursor']);
        $second=$this->getJson($url.'?after='.$first['nextCursor'])
            ->assertOk()->assertJsonCount(2,'items')->json();
        $this->assertNull($second['nextCursor']);
        $this->assertCount(52,array_unique(array_merge(
            array_column($first['items'],'submissionId'),
            array_column($second['items'],'submissionId'),
        )));
        $this->getJson($url.'?after=not-a-uuid')
            ->assertUnprocessable();
        $this->getJson($url.'?after='.$second['items'][1]['submissionId'])
            ->assertOk()->assertJsonPath('items',[]);
        $this->as('outsider');
        $this->getJson($url.'?after='.$first['nextCursor'])
            ->assertNotFound();
    }

    private function signedMediaPolicyV3(array $allowed,int $from=1):array
    {
        $a=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $root=$a->contract_json;
        $previous=$a->latest_policy_contract??$root;
        return $this->signed('owner','pb3.assignment-policy.v3',[
            'version'=>3,'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'rootPolicyHash'=>hash('sha256',$root),
            'previousPolicyHash'=>hash('sha256',$previous),
            'fromPolicyRevision'=>$from,'toPolicyRevision'=>$from+1,
            'photoGoal'=>30,'allowedMedia'=>$allowed,
            'requiredCategory'=>false,'descriptionMinLength'=>0,
            'requiredGps'=>false,
        ]);
    }
    private function signedPerKindPolicyV4(
        array $allowed,?int $videoGoal,?int $audioGoal,int $from=1
    ):array
    {
        $a=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $root=$a->contract_json;
        $previous=$a->latest_policy_contract??$root;
        return $this->signed('owner','pb3.assignment-policy.v4',[
            'version'=>4,'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'rootPolicyHash'=>hash('sha256',$root),
            'previousPolicyHash'=>hash('sha256',$previous),
            'fromPolicyRevision'=>$from,'toPolicyRevision'=>$from+1,
            'photoGoal'=>30,'allowedMedia'=>$allowed,
            'requiredCategory'=>false,'descriptionMinLength'=>0,
            'requiredGps'=>false,
            'videoGoal'=>$videoGoal,'audioGoal'=>$audioGoal,
        ]);
    }

    private function signedMediaRequirementsV5(array $allowed,array $videoRules,
        array $audioRules,int $from=1):array
    {
        $a=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $root=$a->contract_json;
        $previous=$a->latest_policy_contract??$root;
        return $this->signed('owner','pb3.assignment-policy.v5',[
            'version'=>5,'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'rootPolicyHash'=>hash('sha256',$root),
            'previousPolicyHash'=>hash('sha256',$previous),
            'fromPolicyRevision'=>$from,'toPolicyRevision'=>$from+1,
            'photoGoal'=>30,'allowedMedia'=>$allowed,
            'requiredCategory'=>false,'descriptionMinLength'=>0,
            'requiredGps'=>false,
            'videoGoal'=>in_array('video',$allowed,true)?2:null,
            'audioGoal'=>in_array('audio',$allowed,true)?1:null,
            'videoRequirements'=>$videoRules,'audioRequirements'=>$audioRules,
        ]);
    }

    public function test_v5_per_kind_requirements_are_owner_signed_exact_and_not_plaintext():void
    {
        $this->createAssignment();
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId.'/policy';
        $disabled=['requiredCategory'=>false,'descriptionMinLength'=>0,'requiredGps'=>false];
        $strict=['requiredCategory'=>true,'descriptionMinLength'=>12,'requiredGps'=>true];
        $invalid=$this->signedMediaRequirementsV5(['photo','audio'],$strict,$strict);
        $this->postJson($url,$invalid)->assertUnprocessable(); // video disabled
        $invalidMin=$this->signedMediaRequirementsV5(['photo','audio'],$disabled,
            ['requiredCategory'=>true,'descriptionMinLength'=>4001,'requiredGps'=>false]);
        $this->postJson($url,$invalidMin)->assertUnprocessable();
        $wrongOrder=$this->signedMediaRequirementsV5(['photo','audio'],$disabled,[
            'requiredGps'=>true,'descriptionMinLength'=>12,'requiredCategory'=>true,
        ]);
        $this->postJson($url,$wrongOrder)->assertUnprocessable();
        $valid=$this->signedMediaRequirementsV5(
            ['photo','video','audio'],$disabled,$strict);
        $this->postJson($url,$valid)->assertOk()
            ->assertJsonPath('policyRevision',2);
        $this->postJson($url,$valid)->assertOk()
            ->assertJsonPath('unchanged',true); // lost ACK
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.policyAmendmentContract',$valid['contract'])
            ->assertJsonPath('items.0.policyAmendmentSignature',$valid['signature'])
            ->assertJsonPath('items.0.videoGoal',2)
            ->assertJsonPath('items.0.audioGoal',1);
        $this->assertStringNotContainsString('latitude',$valid['contract']);
        $this->assertStringNotContainsString('private-description',$valid['contract']);
        $old=$this->signedPerKindPolicyV4(['photo','video','audio'],2,1,2);
        $this->postJson($url,$old)->assertConflict(); // cannot downgrade to v4
        $unchanged=$this->signedMediaRequirementsV5(
            ['photo','video','audio'],$disabled,$strict,2);
        $this->postJson($url,$unchanged)->assertConflict();
        $changed=$this->signedMediaRequirementsV5(
            ['photo','video','audio'],$strict,$strict,2);
        $this->postJson($url,$changed)->assertOk()
            ->assertJsonPath('policyRevision',3);
        $this->assertDatabaseCount('assignment_policy_events_v1',2);
    }

    private function signedAdvancedPolicyV6(array $allowed,array $photoAdvanced,
        array $videoAdvanced,array $audioAdvanced,int $from=1):array
    {
        $row=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $flags=['requiredCategory'=>false,'descriptionMinLength'=>0,'requiredGps'=>false];
        return $this->signed('owner','pb3.assignment-policy.v6',[
            'version'=>6,'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'rootPolicyHash'=>hash('sha256',$row->contract_json),
            'previousPolicyHash'=>hash('sha256',$row->latest_policy_contract??$row->contract_json),
            'fromPolicyRevision'=>$from,'toPolicyRevision'=>$from+1,
            'photoGoal'=>in_array('photo',$allowed,true)?30:null,'allowedMedia'=>$allowed,
            'requiredCategory'=>false,'descriptionMinLength'=>0,
            'requiredGps'=>false,'videoGoal'=>in_array('video',$allowed,true)?2:null,
            'audioGoal'=>in_array('audio',$allowed,true)?1:null,
            'videoRequirements'=>$flags,'audioRequirements'=>$flags,
            'photoAdvanced'=>$photoAdvanced,'videoAdvanced'=>$videoAdvanced,
            'audioAdvanced'=>$audioAdvanced,
        ]);
    }

    private function signedImportPolicy(mixed $allow,int $from=1):array
    {
        $empty=['allowedCategories'=>[],'requiredTags'=>[]];
        $v6=$this->signedAdvancedPolicyV6(['photo','video','audio'],$empty,$empty,$empty,$from);
        $body=json_decode($v6['contract'],true,32,JSON_THROW_ON_ERROR);
        $body['version']=7;
        $body['allowImport']=$allow;
        return $this->signed('owner','pb3.assignment-policy.v7',$body);
    }

    private function signedNumberPolicy(bool $number,int $from=1):array
    {
        $v7=$this->signedImportPolicy(true,$from);
        $body=json_decode($v7['contract'],true,32,JSON_THROW_ON_ERROR);
        $body['version']=8;$body['numberFiles']=$number;
        return $this->signed('owner','pb3.assignment-policy.v8',$body);
    }

    private function signedEditPolicy(mixed $allow,int $from=1):array
    {
        $v8=$this->signedNumberPolicy(true,$from);
        $body=json_decode($v8['contract'],true,32,JSON_THROW_ON_ERROR);
        $body['version']=9;$body['allowEdit']=$allow;
        return $this->signed('owner','pb3.assignment-policy.v9',$body);
    }

    public function test_v9_editing_policy_denies_owned_and_submitted_version_links_without_mutating_originals():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId;
        $this->postJson($url.'/policy',$this->signedEditPolicy('false'))->assertUnprocessable();
        $this->postJson($url.'/policy',$this->signedEditPolicy(false))->assertOk();
        $owner=$this->people['owner']['account'];
        $media=function(string $role){
            $m=$this->mediaAndGrant('video');
            DB::table('media_recipient_grants_v1')->where('id',$m['grantId'])->delete();
            DB::table('media_files_v1')->where('id',$m['id'])->update([
                'account_id'=>$this->people[$role]['account'],'device_id'=>$this->people[$role]['device'],
            ]);
            return $m;
        };
        $root=$media('owner');$next=$media('owner');$third=$media('owner');
        $personal=$media('owner');$personalNext=$media('owner');
        $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $claim=['version'=>1,'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$owner,'source'=>'import','policyRevision'=>2,
            'policyHash'=>hash('sha256',$a->latest_policy_contract),
            'mediaId'=>$root['id'],'mediaContractHash'=>$root['hash'],'mediaType'=>'video'];
        $this->postJson($url.'/owned-media',$this->signed('owner','pb3.assignment-owned-import.v1',$claim))->assertCreated();
        $revision=function(string $role,array $root,array $head,array $next,int $from=1){
            return $this->signed($role,'pb3.media-revision.v1',[
                'version'=>1,'linkId'=>(string)Str::uuid(),'operationId'=>(string)Str::uuid(),
                'accountId'=>$this->people[$role]['account'],'rootMediaId'=>$root['id'],
                'previousMediaId'=>$head['id'],'newMediaId'=>$next['id'],
                'rootContractHash'=>$root['hash'],'previousContractHash'=>$head['hash'],
                'newContractHash'=>$next['hash'],'fromRevision'=>$from,'toRevision'=>$from+1,
            ]);
        };
        $blocked=$revision('owner',$root,$root,$next);
        $this->postJson('/media/v1/revisions',$blocked)->assertConflict();
        $this->postJson('/media/v1/revisions',$revision('owner',$personal,$personal,$personalNext))->assertCreated();
        $this->as('recipient');
        $submitted=$this->signedP2PhotoGrantFixture();
        $this->postJson($url.'/media-submissions',$this->signedP2PhotoSubmit($submitted))->assertCreated();
        $newPhoto=$this->mediaAndGrant('photo');
        DB::table('media_recipient_grants_v1')->where('id',$newPhoto['grantId'])->delete();
        $this->postJson('/media/v1/revisions',$revision('recipient',$submitted,$submitted,$newPhoto))->assertConflict();
        $this->as('owner');
        $this->assertDatabaseCount('media_revision_links_v1',1);
        $this->postJson($url.'/policy',$this->signedEditPolicy(true,2))->assertOk();
        $record=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        DB::table('assignment_records_v1')->where('id',$this->assignmentId)->update(['latest_policy_signature'=>$record->owner_signature]);
        $this->postJson('/media/v1/revisions',$blocked)->assertConflict();
        DB::table('assignment_records_v1')->where('id',$this->assignmentId)->update(['latest_policy_signature'=>$record->latest_policy_signature]);
        $this->postJson('/media/v1/revisions',$blocked)->assertCreated();
        $this->as('recipient');
        $this->postJson('/media/v1/revisions',$revision('recipient',$submitted,$submitted,$newPhoto))->assertCreated();
        $extra=$media('recipient');
        DB::table('assignment_invites_v1')->where('assignment_id',$this->assignmentId)->where('recipient_account_id',$this->people['recipient']['account'])->update(['state'=>'pending']);
        $this->postJson('/media/v1/revisions',$revision('recipient',$submitted,$newPhoto,$extra,2))->assertConflict();
        $this->as('owner');
        // An accepted version shares the assignment's restrictions but not
        // its grants. Generic archive must not silently remove either version.
        config()->set('browser_archive.write_enabled',true);
        foreach([$root,$next] as $file){
            $archive=$this->signed('owner','pb3.browser-archive.v1',[
                'version'=>1,'accountId'=>$owner,
                'writerDeviceId'=>$this->people['owner']['device'],
                'operationId'=>(string)Str::uuid(),'kind'=>'media',
                'assetId'=>$file['id'],'action'=>'archive','expectedRevision'=>0,
            ]);
            $this->postJson('/browser/v1/archive/actions',[
                'command'=>$archive['contract'],'signature'=>$archive['signature'],
            ])->assertConflict();
            $this->assertDatabaseMissing('browser_archive_entries_v1',['asset_id'=>$file['id']]);
        }
        $this->assertSame([$this->assignmentId],
            \App\Assignments\AssignmentFileAccess::mediaScopeIds($owner,[$next['id']]));
        $this->assertSame([],\App\Assignments\AssignmentFileAccess::mediaScopeIds($owner,[$personalNext['id']]));
        $this->postJson($url.'/policy',$this->signedEditPolicy(false,3))->assertOk();
        $this->postJson('/media/v1/revisions',$blocked)->assertOk()->assertJsonPath('unchanged',true);
        $this->postJson('/media/v1/revisions',$revision('owner',$root,$next,$third,2))->assertConflict();
        // The restriction must also hold for a mutator given only the new ID.
        try{
            \App\Assignments\AssignmentFileAccess::requireMediaEdit($owner,[$next['id']]);
            $this->fail('linked version must not bypass current assignment policy');
        }catch(\Symfony\Component\HttpKernel\Exception\HttpException $error){
            $this->assertSame(409,$error->getStatusCode());
        }
        $this->assertDatabaseCount('media_revision_links_v1',3);
        $this->assertDatabaseHas('media_files_v1',['id'=>$root['id'],'state'=>'active','contract_hash'=>$root['hash']]);
        $this->assertDatabaseHas('media_files_v1',['id'=>$submitted['id'],'state'=>'active','contract_hash'=>$submitted['hash']]);
    }

    public function test_owner_edit_retains_original_and_assignment_scope_without_duplicate_progress():void
    {
        $this->createAssignment();
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId;
        $this->postJson($url.'/policy',$this->signedNumberPolicy(true))->assertOk();
        $owner=$this->people['owner']['account'];
        $file=function()use($owner){
            $m=$this->mediaAndGrant('photo');
            DB::table('media_recipient_grants_v1')->where('id',$m['grantId'])->delete();
            DB::table('media_files_v1')->where('id',$m['id'])->update([
                'account_id'=>$owner,'device_id'=>$this->people['owner']['device'],
            ]);
            return $m;
        };
        $source=$file();$copy=$file();$other=$file();$blocked=$file();
        $proof=function(array $media,string $sourceKind,?string $sourceId=null)use($owner){
            $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
            $c=['version'=>1,'assignmentId'=>$this->assignmentId,'ownerAccountId'=>$owner,
                'source'=>$sourceKind,'policyRevision'=>(int)$a->policy_revision,
                'policyHash'=>hash('sha256',$a->latest_policy_contract??$a->contract_json),
                'mediaId'=>$media['id'],'mediaContractHash'=>$media['hash'],'mediaType'=>'photo'];
            if($sourceId!==null)$c['sourceMediaId']=$sourceId;
            return $this->signed('owner','pb3.assignment-owned-'.$sourceKind.'.v1',$c);
        };
        $this->postJson($url.'/owned-media',$proof($source,'import'))->assertCreated();
        $this->postJson($url.'/owned-media',$proof($copy,'edit',$other['id']))->assertConflict();
        $policy=json_decode($this->signedNumberPolicy(true,2)['contract'],true,32,JSON_THROW_ON_ERROR);
        $policy['allowImport']=false;
        $this->postJson($url.'/policy',$this->signed('owner','pb3.assignment-policy.v8',$policy))->assertOk();
        $this->postJson($url.'/owned-media',$proof($copy,'edit',$copy['id']))->assertUnprocessable();
        $edit=$proof($copy,'edit',$source['id']);
        $this->postJson($url.'/owned-media',$edit)->assertCreated();
        $this->postJson($url.'/owned-media',$edit)->assertOk()->assertJsonPath('unchanged',true);
        $this->getJson($url.'/editor')->assertJsonPath('items.0.confirmedPhotoCount',1);
        $this->assertDatabaseHas('assignment_owned_media_v1',[
            'media_id'=>$copy['id'],'edited_from_media_id'=>$source['id'],'file_number'=>2,
        ]);
        $this->assertDatabaseHas('media_files_v1',['id'=>$source['id'],'state'=>'active']);
        $this->assertDatabaseCount('media_tombstones_v1',0);
        $items=collect($this->getJson('/media/v1')->assertOk()->json('items'))->keyBy('mediaId');
        $this->assertSame($this->assignmentId,$items[$copy['id']]['assignmentId']);
        $this->assertSame(2,$items[$copy['id']]['assignmentFileNumber']);
        $this->postJson($url.'/policy',$this->signedEditPolicy(false,3))->assertOk();
        $this->postJson($url.'/owned-media',$proof($blocked,'edit',$copy['id']))->assertConflict();
        $this->assertDatabaseMissing('assignment_owned_media_v1',['media_id'=>$blocked['id']]);
    }

    public function test_explicit_owner_replacement_moves_progress_and_number_only_after_durable_receipt():void
    {
        $this->createAssignment();
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId;
        $this->postJson($url.'/policy',$this->signedNumberPolicy(true))->assertOk();
        $owner=$this->people['owner']['account'];
        $expiry=now()->addHours(12)->getTimestampMs();
        $file=function()use($owner,$expiry){
            $m=$this->mediaAndGrant('photo');
            DB::table('media_recipient_grants_v1')->where('id',$m['grantId'])->delete();
            DB::table('media_files_v1')->where('id',$m['id'])->update([
                'account_id'=>$owner,'device_id'=>$this->people['owner']['device'],'expires_at'=>$expiry,
            ]);
            return $m;
        };
        $source=$file();$next=$file();$fork=$file();
        $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $base=['version'=>1,'assignmentId'=>$this->assignmentId,'ownerAccountId'=>$owner,
            'source'=>'import','policyRevision'=>(int)$a->policy_revision,
            'policyHash'=>hash('sha256',$a->latest_policy_contract),
            'mediaId'=>$source['id'],'mediaContractHash'=>$source['hash'],'mediaType'=>'photo'];
        $this->postJson($url.'/owned-media',$this->signed('owner','pb3.assignment-owned-import.v1',$base))->assertCreated();
        $replace=function(array $file,array $original)use($base){
            $current=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
            return $this->signed('owner','pb3.assignment-owned-replace.v1',[
                ...$base,'source'=>'replace','mediaId'=>$file['id'],'mediaContractHash'=>$file['hash'],
                'policyRevision'=>(int)$current->policy_revision,'policyHash'=>hash('sha256',$current->latest_policy_contract),
                'sourceMediaId'=>$original['id'],'sourceContractHash'=>$original['hash'],
            ]);
        };
        $proof=$replace($next,$source);
        $this->getJson('/assignments/v1/capabilities')->assertOk()->assertJsonPath('ownerPhotoReplacement',false);
        $this->postJson($url.'/owned-media',$proof)->assertConflict(); // operator default off
        $policy=json_decode($this->signedEditPolicy(true,2)['contract'],true,32,JSON_THROW_ON_ERROR);
        $policy['version']=10;$policy['replaceOriginal']=true;
        $this->postJson($url.'/policy',$this->signed('owner','pb3.assignment-policy.v10',$policy))->assertConflict();
        config()->set('media_sync.assignment_replacement_enabled',true);
        config()->set('media_sync.cleanup_enabled',true);
        $this->getJson('/assignments/v1/capabilities')->assertOk()->assertJsonPath('ownerPhotoReplacement',true);
        $this->postJson($url.'/owned-media',$proof)->assertConflict(); // old policy keeps originals
        $bad=$policy;$bad['allowEdit']=false;
        $this->postJson($url.'/policy',$this->signed('owner','pb3.assignment-policy.v10',$bad))->assertUnprocessable();
        $this->postJson($url.'/policy',$this->signed('owner','pb3.assignment-policy.v10',$policy))->assertOk();
        $proof=$replace($next,$source);
        $this->postJson($url.'/owned-media',$proof)->assertConflict(); // no durable receipt
        $this->assertDatabaseHas('media_files_v1',['id'=>$source['id'],'state'=>'active']);
        $this->assertDatabaseCount('media_tombstones_v1',0);
        // Fixture of the exact durable activation receipt and active placements.
        $chunks=[];
        foreach(['metadata','data'] as $i=>$kind){
            $id=(string)Str::uuid();$digest=hash('sha256',$kind);
            DB::table('media_chunks_v1')->insert([
                'id'=>$id,'media_id'=>$next['id'],'chunk_index'=>$i,'kind'=>$kind,
                'plain_bytes'=>32,'bytes'=>48,'sha256'=>$digest,'iv'=>str_repeat('a',16),
                'state'=>'active','created_at'=>now(),'updated_at'=>now(),
            ]);
            DB::table('media_chunk_locations_v1')->insert([
                'id'=>(string)Str::uuid(),'chunk_id'=>$id,'provider'=>'fixture',
                'object_key'=>'fixture/'.$id,'sha256'=>$digest,'bytes'=>48,'state'=>'active',
                'created_at'=>now(),'updated_at'=>now(),
            ]);
            $chunks[]=['chunkId'=>$id,'index'=>$i,'sha256'=>$digest,'bytes'=>48];
        }
        $nextRow=DB::table('media_files_v1')->where('id',$next['id'])->first();
        $receipt=['mediaId'=>$next['id'],'operationId'=>$nextRow->operation_id,
            'mediaType'=>'photo','expiresAt'=>$expiry,'chunks'=>$chunks];
        $receipt['receiptHash']=hash('sha256',json_encode($receipt,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR));
        DB::table('media_files_v1')->where('id',$next['id'])->update(['receipt'=>json_encode($receipt)]);
        $wrong=$source;$wrong['hash']=str_repeat('f',64);
        $this->postJson($url.'/owned-media',$replace($next,$wrong))->assertConflict();
        $this->as('outsider');
        $this->postJson($url.'/owned-media',$proof)->assertUnauthorized();
        $this->as('owner');
        // A source with an independently signed publication policy is not
        // eligible for implicit deletion, even with a valid new receipt.
        DB::table('public_card_policies_v1')->insert([
            'kind'=>'media','subject_id'=>$source['id'],'account_id'=>$owner,
            'revision'=>1,'contract_hash'=>str_repeat('c',64),'contract_json'=>'{}','signature'=>'fixture',
        ]);
        $this->postJson($url.'/owned-media',$proof)->assertConflict();
        $this->assertDatabaseCount('media_tombstones_v1',0);
        DB::table('public_card_policies_v1')->where('kind','media')->where('subject_id',$source['id'])->delete();
        DB::table('media_files_v1')->where('id',$next['id'])->update(['expires_at'=>$expiry+1]);
        $this->postJson($url.'/owned-media',$proof)->assertConflict();
        DB::table('media_files_v1')->where('id',$next['id'])->update(['expires_at'=>$expiry]);
        $this->postJson($url.'/owned-media',$proof)->assertCreated()
            ->assertJsonPath('fileNumber',1)->assertJsonPath('originalLogicallyDeleted',true)
            ->assertJsonPath('sourceMediaId',$source['id']);
        $this->getJson($url.'/editor')->assertJsonPath('items.0.confirmedPhotoCount',1);
        $catalog=collect($this->getJson('/media/v1')->assertOk()
            ->assertJsonMissing(['mediaId'=>$source['id']])->json('items'))->keyBy('mediaId');
        $this->assertSame($this->assignmentId,$catalog[$next['id']]['assignmentId']);
        $this->assertSame(1,$catalog[$next['id']]['assignmentFileNumber']);
        $this->assertArrayNotHasKey('assignmentId',$catalog[$fork['id']]);
        $this->assertDatabaseHas('assignment_owned_media_v1',[
            'media_id'=>$next['id'],'file_number'=>1,'edited_from_media_id'=>null,
        ]);
        $this->assertDatabaseMissing('assignment_owned_media_v1',['media_id'=>$source['id']]);
        $this->assertDatabaseHas('media_files_v1',['id'=>$source['id'],'state'=>'deleting']);
        $this->assertDatabaseHas('media_tombstones_v1',['media_id'=>$source['id'],'account_id'=>$owner]);
        $this->assertDatabaseHas('media_files_v1',['id'=>$next['id'],'state'=>'active']);
        $this->getJson('/media/v1/'.$source['id'].'/manifests')->assertGone();
        $this->postJson($url.'/owned-media',$replace($fork,$source))->assertConflict();
        // Replay remains exact after physical cleanup and when operator disables writes.
        DB::table('media_files_v1')->where('id',$source['id'])->delete();
        config()->set('media_sync.assignment_replacement_enabled',false);
        $this->postJson($url.'/owned-media',$proof)->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_owned_replacements_v1',1);
        $this->assertDatabaseCount('media_tombstones_v1',1);
        $this->postJson('/media/v1/replacement-receipts',['mediaIds'=>[$source['id'],$fork['id']]])
            ->assertOk()->assertJsonCount(1,'items')
            ->assertJsonPath('items.0.contract',$proof['contract'])
            ->assertJsonPath('items.0.signature',$proof['signature'])
            ->assertJsonPath('items.0.originalLogicallyDeleted',true);
        $this->postJson('/media/v1/replacement-receipts',['mediaIds'=>[$source['id'],$source['id']]])
            ->assertUnprocessable();
        $this->as('outsider');
        $this->postJson('/media/v1/replacement-receipts',['mediaIds'=>[$source['id']]])
            ->assertOk()->assertJsonCount(0,'items');
    }

    public function test_owner_assignment_preview_grant_is_source_bound_and_never_exposes_original():void
    {
        $this->assertAssignmentStillPreview('photo');
    }

    public function test_owner_assignment_video_still_grant_never_exposes_video_or_audio():void
    {
        $this->assertAssignmentStillPreview('video');
    }

    public function test_owner_assignment_audio_type_tile_grant_never_exposes_recording():void
    {
        $this->assertAssignmentStillPreview('audio');
    }

    public function test_viewer_can_receive_explicit_preview_but_cannot_submit():void
    {
        $this->assertAssignmentStillPreview('photo','viewer');
    }

    public function test_curator_can_review_explicit_grant_without_submission_authority():void
    {
        $this->assertAssignmentStillPreview('photo','curator');
    }

    private function assertAssignmentStillPreview(string $sourceKind,string $role='contributor'):void
    {
        $this->createAssignment();$invite=$this->invite($role);$this->accept($invite);
        if($role!=='contributor'){
            $this->as('recipient');
            $this->getJson('/assignments/v1')->assertOk()->assertJsonPath('items.0.assignmentId',$this->assignmentId);
            $this->getJson('/assignments/v1/invites/received')->assertOk()->assertJsonPath('items.0.role',$role);
            $asset=$this->mediaAndGrant('photo');
            $this->postJson('/assignments/v1/'.$this->assignmentId.'/media-submissions',
                $this->signedP2PhotoSubmit($asset))->assertForbidden();
        }
        $this->as('owner');
        $owner=$this->people['owner']['account'];
        $recipient=$this->people['recipient']['account'];
        $file=function(string $kind='photo')use($owner){
            $m=$this->mediaAndGrant($kind);
            DB::table('media_recipient_grants_v1')->where('id',$m['grantId'])->delete();
            DB::table('media_files_v1')->where('id',$m['id'])->update([
                'account_id'=>$owner,'device_id'=>$this->people['owner']['device'],
            ]);
            return $m;
        };
        $source=$file($sourceKind);$preview=$file();$other=$file();
        if($sourceKind!=='photo')$this->postJson('/assignments/v1/'.$this->assignmentId.'/policy',
            $this->signedNumberPolicy(true))->assertOk();
        $sourceExpiry=(int)DB::table('media_files_v1')->where('id',$source['id'])->value('expires_at');
        DB::table('media_files_v1')->where('id',$preview['id'])->update(['expires_at'=>$sourceExpiry]);
        $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $this->postJson('/assignments/v1/'.$a->id.'/owned-media',$this->signed('owner','pb3.assignment-owned-import.v1',[
            'version'=>1,'assignmentId'=>$a->id,'ownerAccountId'=>$owner,'source'=>'import',
            'policyRevision'=>(int)$a->policy_revision,'policyHash'=>hash('sha256',$a->latest_policy_contract??$a->contract_json),
            'mediaId'=>$source['id'],'mediaContractHash'=>$source['hash'],'mediaType'=>$sourceKind,
        ]))->assertCreated();
        $grant=[
            'version'=>4,'grantId'=>(string)Str::uuid(),'mediaId'=>$preview['id'],
            'ownerAccountId'=>$owner,'recipientAccountId'=>$recipient,'assignmentId'=>$a->id,
            'sourceMediaId'=>$source['id'],'sourceContractHash'=>$source['hash'],
            'recipientKeyDigest'=>str_repeat('a',64),'mediaContractHash'=>$preview['hash'],
            'scope'=>'preview_read','expiresAt'=>now()->addMinutes(10)->getTimestampMs(),
            'envelope'=>['ephemeralSpki'=>$this->people['owner']['spki'],'salt'=>P::encode(random_bytes(16)),
                'iv'=>P::encode(random_bytes(12)),'ciphertext'=>P::encode(random_bytes(48))],
        ];
        $url='/media-shares/v1/grants';
        $send=fn(array $g)=>$this->postJson($url,$this->signed('owner','pb3.media-grant.v4',$g));
        $send([...$grant,'scope'=>'read'])->assertUnprocessable();
        $send([...$grant,'sourceMediaId'=>$preview['id'],'sourceContractHash'=>$preview['hash']])->assertUnprocessable();
        $send([...$grant,'sourceMediaId'=>$other['id'],'sourceContractHash'=>$other['hash']])->assertConflict();
        DB::table('media_files_v1')->where('id',$preview['id'])->update(['plain_bytes'=>65537]);
        $send($grant)->assertConflict();
        DB::table('media_files_v1')->where('id',$preview['id'])->update(['plain_bytes'=>256,'expires_at'=>$sourceExpiry+1]);
        $send($grant)->assertConflict();
        DB::table('media_files_v1')->where('id',$preview['id'])->update(['expires_at'=>$sourceExpiry]);
        DB::table('media_files_v1')->where('id',$preview['id'])->update(['media_type'=>'audio']);
        $send($grant)->assertUnprocessable();
        DB::table('media_files_v1')->where('id',$preview['id'])->update(['media_type'=>'photo']);
        $send($grant)->assertCreated();
        $send($grant)->assertOk()->assertJsonPath('unchanged',true);
        $this->as('recipient');
        $reviewUrl=$url.'/'.$grant['grantId'].'/review';
        $decision=[
            'version'=>1,'grantId'=>$grant['grantId'],'assignmentId'=>$a->id,
            'reviewerAccountId'=>$recipient,
            'grantContractHash'=>hash('sha256',$this->signed('owner','pb3.media-grant.v4',$grant)['contract']),
            'decision'=>'approved',
        ];
        $review=$this->signed('recipient','pb3.assignment-media-review.v1',$decision);
        if($role==='curator'){
            $this->postJson($reviewUrl,$review)->assertCreated();
            $this->postJson($reviewUrl,$review)->assertOk();
            $this->postJson($reviewUrl,$this->signed('recipient','pb3.assignment-media-review.v1',
                [...$decision,'decision'=>'changes_requested']))->assertConflict();
            $this->as('owner');
            $this->getJson($reviewUrl)->assertOk()->assertJsonPath('contract',$review['contract']);
            $this->as('outsider');$this->getJson($reviewUrl)->assertNotFound();
            $this->as('recipient');
        }else{$this->postJson($reviewUrl,$review)->assertForbidden();}

        $this->getJson('/media-shares/v1/received')->assertOk()->assertJsonCount(1,'items')
            ->assertJsonPath('items.0.scope','preview_read')->assertJsonPath('items.0.mediaId',$preview['id']);
        $this->getJson($url.'/'.$grant['grantId'])->assertOk()->assertJsonPath('mediaId',$preview['id']);
        $this->getJson('/media/v1/'.$source['id'].'/manifests')->assertNotFound();
        $sourceChunk=(string)Str::uuid();
        DB::table('media_chunks_v1')->insert([
            'id'=>$sourceChunk,'media_id'=>$source['id'],'chunk_index'=>0,'kind'=>'metadata',
            'plain_bytes'=>32,'bytes'=>48,'sha256'=>str_repeat('a',64),'iv'=>str_repeat('a',16),
            'state'=>'active','created_at'=>now(),'updated_at'=>now(),
        ]);
        $this->getJson($url.'/'.$grant['grantId'].'/chunks/'.$sourceChunk)->assertNotFound();
        $this->as('outsider');
        $this->getJson($url.'/'.$grant['grantId'])->assertNotFound();
        $this->as('owner');
        $full=[...$grant,'version'=>5,'grantId'=>(string)Str::uuid(),
            'mediaId'=>$source['id'],'mediaContractHash'=>$source['hash'],'scope'=>'read'];
        unset($full['sourceMediaId'],$full['sourceContractHash']);
        $sendFull=fn(array $g)=>$this->postJson($url,$this->signed('owner','pb3.media-grant.v5',$g));
        $sendFull($full)->assertCreated();
        $policy=function(mixed $mode,int $from){
            $v9=json_decode($this->signedEditPolicy(true,$from)['contract'],true,32,JSON_THROW_ON_ERROR);
            $v9['version']=11;$v9['replaceOriginal']=false;$v9['viewMode']=$mode;
            return $this->signed('owner','pb3.assignment-policy.v11',$v9);
        };
        $policyUrl='/assignments/v1/'.$this->assignmentId.'/policy';
        $from=(int)$a->policy_revision;
        $this->postJson($policyUrl,$policy('invalid',$from))->assertUnprocessable();
        $this->postJson($policyUrl,$policy('preview',$from))->assertOk();
        $sendFull([...$full,'grantId'=>(string)Str::uuid()])->assertConflict();
        $personal=[...$full,'version'=>1,'grantId'=>(string)Str::uuid()];
        unset($personal['assignmentId']);
        $this->postJson($url,$this->signed('owner','pb3.media-grant.v1',$personal))->assertConflict();
        $this->as('recipient');
        $this->getJson($url.'/'.$full['grantId'])->assertGone();
        $this->getJson($url.'/'.$grant['grantId'])->assertOk();
        $this->as('owner');
        $this->postJson($policyUrl,$policy('none',$from+1))->assertOk();
        $send([...$grant,'grantId'=>(string)Str::uuid()])->assertConflict();
        $this->as('recipient');
        $this->getJson($url.'/'.$grant['grantId'])->assertGone();
        $this->getJson('/media-shares/v1/received')->assertOk()->assertJsonCount(0,'items');
        $this->as('owner');
        $this->postJson($policyUrl,$policy('full',$from+2))->assertOk();
        $sharing=function(mixed $allow,int $revision)use($policy){
            $v12=json_decode($policy('full',$revision)['contract'],true,32,JSON_THROW_ON_ERROR);
            $v12['version']=12;$v12['allowShare']=$allow;
            return $this->signed('owner','pb3.assignment-policy.v12',$v12);
        };
        $this->postJson($policyUrl,$sharing('false',$from+3))->assertUnprocessable();
        $this->postJson($policyUrl,$sharing(false,$from+3))->assertOk();
        $sendFull([...$full,'grantId'=>(string)Str::uuid()])->assertConflict();
        $send([...$grant,'grantId'=>(string)Str::uuid()])->assertConflict();
        $this->postJson($url,$this->signed('owner','pb3.media-grant.v1',$personal))->assertConflict();
        // A previously accepted grant remains readable under the independent view ceiling.
        $this->as('recipient');
        $this->getJson($url.'/'.$full['grantId'])->assertOk();
        $this->getJson($url.'/'.$grant['grantId'])->assertOk();
        $this->as('owner');
        $this->postJson($policyUrl,$policy('preview',$from+4))->assertConflict();
        $this->postJson($policyUrl,$sharing(true,$from+4))->assertOk();
        $sendFull([...$full,'grantId'=>(string)Str::uuid()])->assertCreated();
        $send([...$grant,'grantId'=>(string)Str::uuid()])->assertCreated();
        $this->as('recipient');
        $this->getJson($url.'/'.$full['grantId'])->assertOk();
        $this->getJson($url.'/'.$grant['grantId'])->assertOk();
        DB::table('assignment_invites_v1')->where('id',$invite)->update(['state'=>'pending']);
        $this->getJson($url.'/'.$grant['grantId'])->assertGone();
        $this->getJson('/media-shares/v1/received')->assertOk()->assertJsonCount(0,'items');
    }

    public function test_v8_numbering_is_shared_monotonic_and_independent_of_original_names():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId;
        $this->postJson($url.'/policy',$this->signedNumberPolicy(true))->assertOk();
        $owner=$this->people['owner']['account'];
        $register=function(string $kind)use($owner,$url){
            $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
            $media=$this->mediaAndGrant($kind);
            DB::table('media_recipient_grants_v1')->where('id',$media['grantId'])->delete();
            DB::table('media_files_v1')->where('id',$media['id'])->update([
                'account_id'=>$owner,'device_id'=>$this->people['owner']['device'],
            ]);
            $claim=['version'=>1,'assignmentId'=>$this->assignmentId,
                'ownerAccountId'=>$owner,'source'=>'import','policyRevision'=>(int)$a->policy_revision,
                'policyHash'=>hash('sha256',$a->latest_policy_contract),
                'mediaId'=>$media['id'],'mediaContractHash'=>$media['hash'],'mediaType'=>$kind];
            $proof=$this->signed('owner','pb3.assignment-owned-import.v1',$claim);
            $this->postJson($url.'/owned-media',$proof)->assertCreated();
            $this->postJson($url.'/owned-media',$proof)->assertOk()->assertJsonPath('unchanged',true);
            return $media['id'];
        };
        $first=$register('video');
        $this->getJson('/media/v1')->assertJsonPath('items.0.assignmentFileNumber',1);
        $this->as('recipient');
        $photo=$this->signedP2PhotoGrantFixture();
        $this->postJson($url.'/media-submissions',$this->signedP2PhotoSubmit($photo))->assertCreated();
        $this->getJson('/media/v1')->assertJsonPath('items.0.assignmentFileNumber',2);
        $this->as('owner');
        $this->getJson($url.'/media-submissions')->assertJsonPath('items.0.assignmentFileNumber',2);
        $this->postJson($url.'/policy',$this->signedNumberPolicy(false,2))->assertOk();
        $this->getJson('/media/v1')->assertJsonMissingPath('items.0.assignmentFileNumber');
        $this->getJson($url.'/media-submissions')->assertJsonMissingPath('items.0.assignmentFileNumber');
        $this->as('recipient');
        $this->getJson('/media/v1')->assertJsonPath('items.0.assignmentId',$this->assignmentId)
            ->assertJsonMissingPath('items.0.assignmentFileNumber');
        $this->as('owner');
        $this->postJson($url.'/policy',$this->signedNumberPolicy(true,3))->assertOk();
        $this->getJson('/media/v1')->assertJsonPath('items.0.assignmentFileNumber',1);
        $this->getJson($url.'/media-submissions')->assertJsonPath('items.0.assignmentFileNumber',2);
        // Physical removal of the first media row must not recycle its number.
        DB::table('media_files_v1')->where('id',$first)->delete();
        $third=$register('audio');
        $this->getJson('/media/v1')->assertJsonPath('items.0.mediaId',$third)
            ->assertJsonPath('items.0.assignmentFileNumber',3);
        $this->assertDatabaseHas('assignment_records_v1',['id'=>$this->assignmentId,'last_file_number'=>3]);
    }

    public function test_owned_import_has_separate_signature_and_rejects_disabled_or_stale_policy():void
    {
        $this->createAssignment();
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId;
        $this->postJson($url.'/policy',$this->signedImportPolicy(false))->assertOk();
        $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $owner=$this->people['owner']['account'];
        $media=$this->mediaAndGrant('video');
        DB::table('media_recipient_grants_v1')->where('id',$media['grantId'])->delete();
        DB::table('media_files_v1')->where('id',$media['id'])->update([
            'account_id'=>$owner,'device_id'=>$this->people['owner']['device'],
        ]);
        $claim=['version'=>1,'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$owner,'source'=>'import','policyRevision'=>2,
            'policyHash'=>hash('sha256',$a->latest_policy_contract),
            'mediaId'=>$media['id'],'mediaContractHash'=>$media['hash'],'mediaType'=>'video'];
        $proof=$this->signed('owner','pb3.assignment-owned-import.v1',$claim);
        $this->postJson($url.'/owned-media',$proof)->assertConflict();
        $this->postJson($url.'/owned-media',$this->signed('owner','pb3.assignment-media-capture.v1',$claim))->assertUnauthorized();
        $this->assertDatabaseCount('assignment_owned_media_v1',0);
        $this->postJson($url.'/policy',$this->signedImportPolicy(true,2))->assertOk();
        $this->postJson($url.'/owned-media',$proof)->assertConflict();
        $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $claim['policyRevision']=3;$claim['policyHash']=hash('sha256',$a->latest_policy_contract);
        $proof=$this->signed('owner','pb3.assignment-owned-import.v1',$claim);
        $this->postJson($url.'/owned-media',$this->signed('owner','pb3.assignment-owned-import.v1',[
            ...$claim,'mediaType'=>'audio',
        ]))->assertConflict();
        $this->as('recipient');
        $this->postJson($url.'/owned-media',$proof)->assertUnauthorized();
        $this->as('owner');
        $this->postJson($url.'/owned-media',$proof)->assertCreated();
        $this->postJson($url.'/owned-media',$proof)->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_owned_media_v1',1);
        $this->getJson('/assignments/v1')->assertJsonPath('items.0.confirmedVideoCount',1);
        $this->getJson('/media/v1')->assertJsonPath('items.0.assignmentId',$this->assignmentId);
        $this->postJson($url.'/policy',$this->signedImportPolicy(false,3))->assertOk();
        $this->postJson($url.'/owned-media',$proof)->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_owned_media_v1',1);
    }

    public function test_owner_p2_capture_receipts_are_idempotent_counted_and_cross_device_visible_without_self_grant():void
    {
        $this->createAssignment();
        $empty=['allowedCategories'=>[],'requiredTags'=>[]];
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId;
        $this->postJson($url.'/policy',$this->signedAdvancedPolicyV6(['photo','video','audio'],$empty,$empty,$empty))
            ->assertOk();
        $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $owner=$this->people['owner']['account'];
        $ids=[];$proofs=[];
        foreach(['photo','video','audio'] as $kind){
            $media=$this->mediaAndGrant($kind);
            DB::table('media_recipient_grants_v1')->where('id',$media['grantId'])->delete();
            DB::table('media_files_v1')->where('id',$media['id'])->update([
                'account_id'=>$owner,'device_id'=>$this->people['owner']['device'],
            ]);
            $at=max((int)$a->starts_at,now()->getTimestampMs());
            $claim=['version'=>1,'assignmentId'=>$this->assignmentId,
                'ownerAccountId'=>$owner,'contributorAccountId'=>$owner,
                'policyRevision'=>2,'policyHash'=>hash('sha256',$a->latest_policy_contract),
                'mediaId'=>$media['id'],'mediaContractHash'=>$media['hash'],
                'mediaType'=>$kind,'startedAt'=>$at,'finishedAt'=>$at+1];
            $proof=$this->signed('owner','pb3.assignment-media-capture.v1',$claim);
            $this->postJson($url.'/owned-media',$this->signed('owner','pb3.assignment-media-capture.v1',[
                ...$claim,'mediaContractHash'=>str_repeat('0',64),
            ]))->assertConflict();
            $this->postJson($url.'/owned-media',$proof)->assertCreated()->assertJsonPath('mediaId',$media['id']);
            $this->postJson($url.'/owned-media',$proof)->assertOk()->assertJsonPath('unchanged',true);
            $ids[$kind]=$media['id'];$proofs[$kind]=$proof;
        }
        $this->assertDatabaseCount('assignment_owned_media_v1',3);
        $this->assertDatabaseCount('media_recipient_grants_v1',0);
        $this->getJson('/assignments/v1')->assertJsonPath('items.0.confirmedPhotoCount',1)
            ->assertJsonPath('items.0.confirmedVideoCount',1)->assertJsonPath('items.0.confirmedAudioCount',1);
        $cloud=$this->getJson('/media/v1')->assertOk()->json('items');
        $this->assertCount(3,$cloud);
        foreach($cloud as $row)$this->assertSame($this->assignmentId,$row['assignmentId']);
        $this->as('recipient');
        $this->postJson($url.'/owned-media',$proofs['video'])->assertUnauthorized();
        $this->assertCount(0,$this->getJson('/media/v1')->assertOk()->json('items'));
        $this->as('owner');
        DB::table('media_files_v1')->where('id',$ids['audio'])->update(['expires_at'=>now()->subSecond()->getTimestampMs()]);
        $this->postJson($url.'/owned-media',$proofs['audio'])->assertOk()->assertJsonPath('unchanged',true);
        $this->getJson('/assignments/v1')->assertJsonPath('items.0.confirmedAudioCount',0);
        $this->assertCount(2,$this->getJson('/media/v1')->assertOk()->json('items'));
    }

    public function test_v7_import_restriction_denies_unbound_grants_and_submissions_before_dek_delivery():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $photo=$this->signedP2PhotoGrantFixture();
        $grantRow=DB::table('media_recipient_grants_v1')->where('id',$photo['grantId'])->first();
        $grant=['contract'=>$grantRow->contract_json,'signature'=>$grantRow->account_signature];
        DB::table('media_recipient_grants_v1')->where('id',$photo['grantId'])->delete();
        DB::table('account_exchange_keys')->insert([
            'account_id'=>$this->people['owner']['account'],
            'descriptor'=>'fixture','account_signature'=>'fixture','sealed_private'=>'{}',
            'descriptor_hash'=>$grantRow->recipient_key_digest,'created_at'=>now(),'updated_at'=>now(),
        ]);
        $this->as('owner');
        $policyUrl='/assignments/v1/'.$this->assignmentId.'/policy';
        $this->postJson($policyUrl,$this->signedImportPolicy('false'))->assertUnprocessable();
        $restriction=$this->signedImportPolicy(false);
        $this->postJson($policyUrl,$restriction)->assertOk()->assertJsonPath('policyRevision',2);
        $this->postJson($policyUrl,$restriction)->assertOk()->assertJsonPath('unchanged',true);
        $empty=['allowedCategories'=>[],'requiredTags'=>[]];
        $this->postJson($policyUrl,$this->signedAdvancedPolicyV6(['photo','video'],$empty,$empty,$empty,2))->assertConflict();
        $this->as('recipient');
        $grantUrl='/media-shares/v1/grants';
        $submitUrl='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $this->postJson($grantUrl,$grant)->assertConflict();
        $this->assertDatabaseMissing('media_recipient_grants_v1',['id'=>$photo['grantId']]);
        $video=$this->mediaAndGrant('video');
        $audio=$this->mediaAndGrant('audio');
        $this->postJson($submitUrl,$this->signedMediaSubmit($video,'video'))->assertConflict();
        $this->postJson($submitUrl,$this->signedMediaSubmit($audio,'audio'))->assertConflict();
        $this->postJson($submitUrl,$this->signedP2PhotoSubmit($photo))->assertConflict();
        $capture=$this->signedCapturedP2PhotoSubmit($photo);
        $signed=json_decode($capture['contract'],true,32,JSON_THROW_ON_ERROR);
        $proof=['captureContract'=>$signed['captureContract'],'captureSignature'=>$signed['captureSignature']];
        $this->postJson($grantUrl,[...$grant,...$proof,'captureSignature'=>P::encode(random_bytes(64))])->assertUnauthorized();
        $wrong=json_decode($this->signedCapturedP2PhotoSubmit($photo,['assignmentId'=>(string)Str::uuid()])['contract'],true);
        $this->postJson($grantUrl,[...$grant,'captureContract'=>$wrong['captureContract'],'captureSignature'=>$wrong['captureSignature']])->assertUnprocessable();
        $this->postJson($grantUrl,[...$grant,...$proof])->assertCreated();
        $this->postJson($submitUrl,$capture)->assertCreated();
        $this->postJson($submitUrl,$capture)->assertOk()->assertJsonPath('unchanged',true);
        $this->assertDatabaseCount('assignment_media_submissions_v1',1);
        $this->as('owner');
        $this->postJson($policyUrl,$this->signedImportPolicy(true,2))->assertOk()->assertJsonPath('policyRevision',3);
        $this->as('recipient');
        $this->postJson($submitUrl,$this->signedMediaSubmit($video,'video'))->assertCreated();
    }

    public function test_v6_independent_media_choices_reject_disabled_grants_and_submissions():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $photo=$this->signedP2PhotoGrantFixture();
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId.'/policy';
        $empty=['allowedCategories'=>[],'requiredTags'=>[]];
        $this->postJson($url,$this->signedAdvancedPolicyV6([], $empty,$empty,$empty))->assertUnprocessable();
        $this->postJson($url,$this->signedAdvancedPolicyV6(['video'], ['allowedCategories'=>['Report'],'requiredTags'=>[]],$empty,$empty))->assertUnprocessable();
        $this->postJson($url,$this->signedAdvancedPolicyV6(['audio','video'],$empty,$empty,$empty))->assertUnprocessable();
        $policy=$this->signedAdvancedPolicyV6(['video'],$empty,$empty,$empty);
        $this->postJson($url,$policy)->assertOk()->assertJsonPath('policyRevision',2);
        $this->getJson('/assignments/v1')->assertJsonPath('items.0.photoGoal',null)
            ->assertJsonPath('items.0.videoGoal',2);
        $a=DB::table('assignment_records_v1')->where('id',$this->assignmentId)->first();
        $this->assertFalse(\App\Assignments\AssignmentGrantScope::permitsMedia($a,'photo'));
        $this->assertTrue(\App\Assignments\AssignmentGrantScope::permitsMedia($a,'video'));
        $this->assertFalse(\App\Assignments\AssignmentGrantScope::permitsMedia($a,'audio'));
        $this->as('recipient');
        $submit='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $this->postJson($submit,$this->signedP2PhotoSubmit($photo))->assertConflict();
        $video=$this->mediaAndGrant('video');
        $this->postJson($submit,$this->signedMediaSubmit($video,'video'))->assertCreated();
        $audio=$this->mediaAndGrant('audio');
        $this->postJson($submit,$this->signedMediaSubmit($audio,'audio'))->assertConflict();
        $this->assertDatabaseCount('assignment_media_submissions_v1',1);
        $this->as('owner');
        $this->postJson($url,$this->signedAdvancedPolicyV6(['audio'],$empty,$empty,$empty,2))->assertOk();
        $this->postJson($url,$this->signedAdvancedPolicyV6(['video','audio'],$empty,$empty,$empty,3))->assertOk();
        $this->postJson($url,$this->signedAdvancedPolicyV6(['photo'],$empty,$empty,$empty,4))->assertOk();
    }

    public function test_v6_advanced_category_tags_are_signed_canonical_and_versioned():void
    {
        $this->createAssignment();
        $this->as('owner');
        $url='/assignments/v1/'.$this->assignmentId.'/policy';
        $empty=['allowedCategories'=>[],'requiredTags'=>[]];
        $photo=['allowedCategories'=>['Report','Интервью'],
            'requiredTags'=>['field','evidence']];
        $video=['allowedCategories'=>['Report'],'requiredTags'=>['evidence']];
        $audio=['allowedCategories'=>['Interview'],'requiredTags'=>['recorded']];
        // Canonical content is PUBLIC vocabulary, not user's chosen values.
        $invalid=$this->signedAdvancedPolicyV6(['photo','audio'],$empty,$video,$audio);
        $this->postJson($url,$invalid)->assertUnprocessable();
        foreach([
            ['requiredTags'=>[],'allowedCategories'=>['Report']],
            ['allowedCategories'=>['Report','Report'],'requiredTags'=>[]],
            ['allowedCategories'=>[' Report'],'requiredTags'=>[]],
            ['allowedCategories'=>['Report'],'requiredTags'=>['tag,other']],
            ['allowedCategories'=>[],'requiredTags'=>['secret'.chr(1)]],
        ] as $invalidRules){
            $candidate=$this->signedAdvancedPolicyV6(
                ['photo','video','audio'],$invalidRules,$video,$audio);
            $this->postJson($url,$candidate)->assertUnprocessable();
        }
        $valid=$this->signedAdvancedPolicyV6(
            ['photo','video','audio'],$photo,$video,$audio);
        $this->postJson($url,$valid)->assertOk()
            ->assertJsonPath('policyRevision',2);
        $this->postJson($url,$valid)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.policyAmendmentContract',$valid['contract'])
            ->assertJsonPath('items.0.videoGoal',2)
            ->assertJsonPath('items.0.audioGoal',1);
        $this->assertStringContainsString('requiredTags',$valid['contract']);
        $this->assertStringNotContainsString('actual-latitude',$valid['contract']);
        $old=$this->signedMediaRequirementsV5(['photo','video','audio'],
            ['requiredCategory'=>false,'descriptionMinLength'=>0,'requiredGps'=>false],
            ['requiredCategory'=>false,'descriptionMinLength'=>0,'requiredGps'=>false],2);
        $this->postJson($url,$old)->assertConflict();
        $unchanged=$this->signedAdvancedPolicyV6(
            ['photo','video','audio'],$photo,$video,$audio,2);
        $this->postJson($url,$unchanged)->assertConflict();
        $changed=$this->signedAdvancedPolicyV6(
            ['photo','video','audio'],$photo,$empty,$audio,2);
        $this->postJson($url,$changed)->assertOk()
            ->assertJsonPath('policyRevision',3);
        $this->assertDatabaseCount('assignment_policy_events_v1',2);
    }

    public function test_v4_media_goals_are_signed_optional_and_never_upload_ceilings():void
    {
        $this->createAssignment();
        $policyUrl='/assignments/v1/'.$this->assignmentId.'/policy';
        $this->as('owner');
        // A goal for a disabled type is invalid, even when correctly signed.
        $forbidden=$this->signedPerKindPolicyV4(['photo','audio'],1,1);
        $this->postJson($policyUrl,$forbidden)->assertUnprocessable();
        $tooLarge=$this->signedPerKindPolicyV4(['photo','video'],1000,null);
        $this->postJson($policyUrl,$tooLarge)->assertUnprocessable();
        $negative=$this->signedPerKindPolicyV4(['photo','video'],-1,null);
        $this->postJson($policyUrl,$negative)->assertUnprocessable();
        $policy=$this->signedPerKindPolicyV4(['photo','video','audio'],2,1);
        $this->postJson($policyUrl,$policy)->assertOk()
            ->assertJsonPath('policyRevision',2);
        $this->postJson($policyUrl,$policy)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.photoGoal',30)
            ->assertJsonPath('items.0.videoGoal',2)
            ->assertJsonPath('items.0.audioGoal',1)
            ->assertJsonPath('items.0.confirmedVideoCount',0);
        $this->assertDatabaseCount('assignment_policy_events_v1',1);
        // An old format cannot silently erase signed video/audio goals.
        $legacy=$this->signedMediaPolicyV3(['photo','video','audio'],2);
        $this->postJson($policyUrl,$legacy)->assertConflict();
        $next=$this->signedPerKindPolicyV4(['photo','video','audio'],3,null,2);
        $this->postJson($policyUrl,$next)->assertOk()
            ->assertJsonPath('policyRevision',3);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.videoGoal',3)
            ->assertJsonPath('items.0.audioGoal',null);
        $this->assertDatabaseCount('assignment_policy_events_v1',2);
    }

    public function test_v4_goals_do_not_block_authorized_media_submissions():void
    {
        $this->createAssignment();
        $invite=$this->invite();
        $this->accept($invite);
        $this->as('owner');
        $policy=$this->signedPerKindPolicyV4(['photo','video'],1,null);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/policy',$policy)
            ->assertOk();
        $videoA=$this->mediaAndGrant('video');
        $videoB=$this->mediaAndGrant('video');
        $this->as('recipient');
        $url='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $this->postJson($url,$this->signedMediaSubmit($videoA,'video'))
            ->assertCreated();
        $this->postJson($url,$this->signedMediaSubmit($videoB,'video'))
            ->assertCreated(); // 2 > target 1; target is not a quota.
        $this->as('owner');
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.videoGoal',1)
            ->assertJsonPath('items.0.confirmedVideoCount',2);
    }

    /**
     * The imported P2 photo is contributor-owned MediaFile ciphertext. The
     * contributor explicitly signs a distinct assignment-scoped v2 media
     * E2EE grant; it is not an original P1 photo_records permission.
     */
    private function signedP2PhotoGrantFixture():array
    {
        $media=$this->mediaAndGrant('photo');
        $manifest=json_encode(['version'=>1,'mediaId'=>$media['id']],JSON_THROW_ON_ERROR);
        $media['hash']=hash('sha256',$manifest);
        DB::table('media_files_v1')->where('id',$media['id'])->update([
            'contract_json'=>$manifest,'contract_hash'=>$media['hash'],
        ]);
        $row=DB::table('media_recipient_grants_v1')
            ->where('id',$media['grantId'])->first();
        $fields=[
            'version'=>2,'grantId'=>$row->id,'mediaId'=>$media['id'],
            'ownerAccountId'=>$this->people['recipient']['account'],
            'recipientAccountId'=>$this->people['owner']['account'],
            'assignmentId'=>$this->assignmentId,
            'recipientKeyDigest'=>$row->recipient_key_digest,
            'mediaContractHash'=>$media['hash'],'scope'=>'read',
            'expiresAt'=>(int)$row->expires_at,
            'envelope'=>[
                'ephemeralSpki'=>$this->people['recipient']['spki'],
                'salt'=>P::encode(random_bytes(16)),
                'iv'=>P::encode(random_bytes(12)),
                'ciphertext'=>P::encode(random_bytes(48)),
            ],
        ];
        $signed=$this->signed('recipient','pb3.media-grant.v2',$fields);
        DB::table('media_recipient_grants_v1')->where('id',$row->id)
            ->update([
                'assignment_id'=>$this->assignmentId,
                'media_contract_hash'=>$media['hash'],
                'contract_json'=>$signed['contract'],
                'contract_hash'=>hash('sha256',$signed['contract']),
                'account_signature'=>$signed['signature'],
            ]);
        return $media;
    }

    private function signedP2PhotoSubmit(array $media):array
    {
        $a=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        return $this->signed('recipient','pb3.assignment-media-submit.v3',[
            'version'=>3,'submissionId'=>(string)Str::uuid(),
            'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'contributorAccountId'=>$this->people['recipient']['account'],
            'mediaId'=>$media['id'],'mediaGrantId'=>$media['grantId'],
            'mediaContractHash'=>$media['hash'],
            'policyRevision'=>(int)$a->policy_revision,
            'policyHash'=>hash('sha256',
                $a->latest_policy_contract??$a->contract_json),
            'kind'=>'photo',
        ]);
    }

    private function signedCapturedP2PhotoSubmit(
        array $media,array $captureChanges=[]
    ):array
    {
        $a=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $hash=hash('sha256',$a->latest_policy_contract??$a->contract_json);
        $now=now()->getTimestampMs();
        $policyStart=(int)(strtotime((string)$a->created_at)*1000);
        $start=max((int)$a->starts_at,$policyStart,$now-1000);
        $finish=max($now,$start+10);
        $claim=array_merge([
            'version'=>1,'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'contributorAccountId'=>$this->people['recipient']['account'],
            'policyRevision'=>(int)$a->policy_revision,
            'policyHash'=>$hash,
            'mediaId'=>$media['id'],'mediaContractHash'=>$media['hash'],
            'mediaType'=>'photo','startedAt'=>$start,'finishedAt'=>$finish,
        ],$captureChanges);
        $capture=$this->signed('recipient',
            'pb3.assignment-media-capture.v1',$claim);
        return $this->signed('recipient','pb3.assignment-media-submit.v4',[
            'version'=>4,'submissionId'=>(string)Str::uuid(),
            'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'contributorAccountId'=>$this->people['recipient']['account'],
            'mediaId'=>$media['id'],'mediaGrantId'=>$media['grantId'],
            'mediaContractHash'=>$media['hash'],
            'policyRevision'=>(int)$a->policy_revision,'policyHash'=>$hash,
            'kind'=>'photo',
            'captureContract'=>$capture['contract'],
            'captureSignature'=>$capture['signature'],
        ]);
    }

    public function test_p2_v4_client_signed_camera_jpeg_is_scoped_to_root_policy_and_owner_e2ee_grant():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $media=$this->signedP2PhotoGrantFixture();
        $input=$this->signedCapturedP2PhotoSubmit($media);
        $url='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $this->as('recipient');
        $this->postJson($url,$input)->assertCreated()
            ->assertJsonPath('unchanged',false);
        $this->postJson($url,$input)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->as('owner');
        $this->getJson($url)->assertOk()->assertJsonCount(1,'items')
            ->assertJsonPath('items.0.mediaId',$media['id'])
            ->assertJsonPath('items.0.mediaType','photo')
            ->assertJsonPath('items.0.capturedInAssignment',true)
            ->assertJsonPath('items.0.contract',$input['contract'])
            ->assertJsonPath('items.0.signature',$input['signature']);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',1);
        $this->assertDatabaseHas('assignment_media_submissions_v1',[
            'media_id'=>$media['id'],
            'capture_contract_json'=>json_decode($input['contract'],true)['captureContract'],
        ]);
        $source='/public-cards/v1/source/media/'.$media['id'];
        $this->getJson($source)->assertNotFound();
        $fields=array_fill_keys(\App\PublicCard\PublicationPolicy::FIELDS,false);
        $fields['description']=true;
        $policy=$this->signed('owner','pb3.public-card-policy.v1',[
            'version'=>1,'kind'=>'assignment','subjectId'=>$this->assignmentId,
            'accountId'=>$this->people['owner']['account'],'revision'=>1,'previousHash'=>str_repeat('0',64),
            'enabled'=>true,'fields'=>$fields,
        ]);
        $this->postJson('/public-cards/v1/policy/assignment/'.$this->assignmentId,$policy)->assertOk();
        $this->as('recipient');
        $scope=$this->getJson($source)->assertOk()->assertJsonPath('submittedPhoto',true)
            ->assertJsonPath('fields.description',true)->assertJsonPath('fields.gps',false);
        $card=$this->signed('recipient','pb3.public-card.v1',[
            'version'=>2,'cardId'=>(string)Str::uuid(),'accountId'=>$this->people['recipient']['account'],
            'sourceKind'=>'media','sourceId'=>$media['id'],'sourceContractHash'=>$media['hash'],
            'tokenHash'=>hash('sha256',random_bytes(32)),'expiresAt'=>now()->addMinute()->getTimestampMs(),
            'bytes'=>128,'sha256'=>hash('sha256',random_bytes(128)),'iv'=>P::encode(random_bytes(12)),
            'width'=>32,'height'=>32,'allowDownload'=>false,
            'ownerEnvelope'=>['iv'=>P::encode(random_bytes(12)),'ciphertext'=>P::encode(random_bytes(128))],
            'policyHash'=>$scope->json('hash'),'fields'=>['description'],
        ]);
        $this->postJson('/public-cards/v1/reserve',$card)->assertCreated();
        $this->as('owner');
        // Read ACL remains independently tied to a live, scoped grant.
        DB::table('media_recipient_grants_v1')->where('id',$media['grantId'])
            ->update(['state'=>'revoked']);
        $this->getJson($url)->assertJsonPath('items',[]);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',0);
        $this->as('recipient');
        $this->getJson($source)->assertForbidden();
        $this->postJson('/public-cards/v1/reserve',$card)->assertForbidden();
        $this->postJson($url,$input)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->assertDatabaseHas('media_files_v1',[
            'id'=>$media['id'],'state'=>'active',
        ]);
    }

    public function test_p2_v4_camera_photo_rejects_forged_policy_media_or_capture_claim():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $media=$this->signedP2PhotoGrantFixture();
        $url='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $this->as('recipient');
        $ok=$this->signedCapturedP2PhotoSubmit($media);
        $invalid=$ok;
        $invalid['signature']=P::encode(random_bytes(64));
        $this->postJson($url,$invalid)->assertUnauthorized();
        foreach([
            ['assignmentId',(string)Str::uuid()],
            ['mediaId',(string)Str::uuid()],
            ['mediaType','video'],
            ['mediaContractHash',str_repeat('f',64)],
            ['policyHash',str_repeat('f',64)],
            ['policyRevision',2],
            ['startedAt',now()->addHour()->getTimestampMs()],
        ] as [$key,$value]){
            $forged=$this->signedCapturedP2PhotoSubmit($media,[$key=>$value]);
            $response=$this->postJson($url,$forged);
            $this->assertContains($response->status(),[403,409,422]);
        }
        $payload=json_decode($ok['contract'],true);
        $payload['captureSignature']=P::encode(random_bytes(64));
        $signed=$this->signed('recipient',
            'pb3.assignment-media-submit.v4',$payload);
        $this->postJson($url,$signed)->assertUnauthorized();
        $this->assertDatabaseCount('assignment_media_submissions_v1',0);
    }

    public function test_p2_contributor_signed_photo_receipt_requires_scoped_grant_and_counts_live_photo():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $media=$this->signedP2PhotoGrantFixture();
        $submission=$this->signedP2PhotoSubmit($media);
        $url='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $this->as('recipient');
        $this->postJson($url,$submission)->assertCreated()
            ->assertJsonPath('unchanged',false);
        $this->postJson($url,$submission)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->as('owner');
        $this->getJson($url)->assertOk()->assertJsonCount(1,'items')
            ->assertJsonPath('items.0.mediaId',$media['id'])
            ->assertJsonPath('items.0.mediaType','photo')
            ->assertJsonPath('items.0.capturedInAssignment',false)
            ->assertJsonPath('items.0.contract',$submission['contract'])
            ->assertJsonPath('items.0.signature',$submission['signature'])
            ->assertJsonPath('items.0.mediaContractHash',$media['hash']);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',1)
            ->assertJsonPath('items.0.confirmedVideoCount',0);
        $this->as('outsider');
        $this->getJson($url)->assertNotFound();
        $this->as('owner');
        DB::table('media_recipient_grants_v1')
            ->where('id',$media['grantId'])->update(['state'=>'revoked']);
        $this->getJson($url)->assertJsonPath('items',[]);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',0);
        // A revoked assignment membership may not leave a "confirmed"
        // P2 photo receipt visible merely because the personal JPEG exists.
        DB::table('media_recipient_grants_v1')
            ->where('id',$media['grantId'])->update(['state'=>'active']);
        DB::table('assignment_invites_v1')
            ->where('assignment_id',$this->assignmentId)
            ->where('recipient_account_id',
                $this->people['recipient']['account'])
            ->update(['state'=>'pending']);
        $this->getJson($url)->assertJsonPath('items',[]);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',0);
        $this->assertDatabaseHas('media_files_v1',[
            'id'=>$media['id'],'state'=>'active',
        ]);
        $this->as('recipient');
        $this->postJson($url,$submission)->assertOk()
            ->assertJsonPath('unchanged',true); // Lost ACK cannot restore grant
    }

    public function test_contributor_curator_grant_requires_accepted_report_and_live_curator():void
    {
        $this->createAssignment();$this->accept($this->invite());
        $this->accept($this->invite('curator','outsider'),'outsider');
        DB::table('account_exchange_keys')->insertOrIgnore([
            'account_id'=>$this->people['owner']['account'],'descriptor'=>'fixture','account_signature'=>'fixture',
            'sealed_private'=>'{}','descriptor_hash'=>str_repeat('a',64),'created_at'=>now(),'updated_at'=>now(),
        ]);
        $this->as('recipient');
        $media=$this->signedP2PhotoGrantFixture();
        $parent=DB::table('media_recipient_grants_v1')->where('id',$media['grantId'])->first();
        $g=json_decode($parent->contract_json,true,32,JSON_THROW_ON_ERROR);
        $g['version']=6;$g['grantId']=(string)Str::uuid();
        $g['recipientAccountId']=$this->people['outsider']['account'];
        $g['recipientKeyDigest']=DB::table('account_exchange_keys')->where('account_id',$g['recipientAccountId'])->value('descriptor_hash');
        $g['expiresAt']=min($g['expiresAt'],now()->addHour()->getTimestampMs());
        $grant=$this->signed('recipient','pb3.media-grant.v6',$g);
        $url='/media-shares/v1/grants';
        $this->postJson($url,$grant)->assertConflict();
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/media-submissions',$this->signedP2PhotoSubmit($media))->assertCreated();
        $this->postJson($url,$grant)->assertCreated();
        $sourceUrl='/assignments/v1/'.$this->assignmentId.'/report-source/'.$media['id'].'?curatorId='.$g['recipientAccountId'];
        $this->getJson($sourceUrl)->assertOk()->assertJsonPath('parentContract',$parent->contract_json);
        $this->as('owner');$this->getJson($sourceUrl)->assertNotFound();
        $this->as('outsider');$this->getJson($sourceUrl)->assertNotFound();
        $this->getJson($url.'/'.$g['grantId'])->assertOk();
        $review=$this->signed('outsider','pb3.assignment-media-review.v1',[
            'version'=>1,'grantId'=>$g['grantId'],'assignmentId'=>$this->assignmentId,
            'reviewerAccountId'=>$g['recipientAccountId'],'grantContractHash'=>hash('sha256',$grant['contract']),
            'decision'=>'changes_requested',
        ]);
        $this->postJson($url.'/'.$g['grantId'].'/review',$review)->assertCreated();
        $this->as('recipient');
        $this->getJson($url.'/'.$g['grantId'].'/review')->assertOk()->assertJsonPath('contract',$review['contract']);
        $submission=DB::table('assignment_media_submissions_v1')->where('media_id',$media['id'])->first();
        $reviews='/assignments/v1/'.$this->assignmentId.'/media-submissions/'.$submission->id.'/reviews';
        $this->getJson($reviews)->assertNotFound();
        $this->as('outsider');$this->getJson($reviews)->assertNotFound();
        $this->as('owner');$this->getJson($reviews)->assertOk()->assertJsonCount(1,'items')
            ->assertJsonPath('items.0.grantContract',$grant['contract'])->assertJsonPath('items.0.contract',$review['contract']);
        // Independent tiny derivative, not a second submission or original key.
        $this->as('recipient');
        $tiny=$this->mediaAndGrant('photo');
        DB::table('media_recipient_grants_v1')->where('id',$tiny['grantId'])->delete();
        DB::table('media_files_v1')->where('id',$tiny['id'])->update(['expires_at'=>$g['expiresAt']]);
        $v7=$g;$v7['version']=7;$v7['grantId']=(string)Str::uuid();$v7['mediaId']=$tiny['id'];
        $v7['mediaContractHash']=$tiny['hash'];$v7['sourceMediaId']=$media['id'];
        $v7['sourceContractHash']=$media['hash'];$v7['scope']='preview_read';
        $tinyGrant=$this->signed('recipient','pb3.media-grant.v7',$v7);
        $this->postJson($url,$tinyGrant)->assertCreated();
        $this->as('outsider');$this->getJson($url.'/'.$v7['grantId'])->assertOk()->assertJsonPath('mediaId',$tiny['id']);
        $tinyReview=$this->signed('outsider','pb3.assignment-media-review.v1',[
            'version'=>1,'grantId'=>$v7['grantId'],'assignmentId'=>$this->assignmentId,
            'reviewerAccountId'=>$v7['recipientAccountId'],'grantContractHash'=>hash('sha256',$tinyGrant['contract']),
            'decision'=>'approved',
        ]);
        $this->postJson($url.'/'.$v7['grantId'].'/review',$tinyReview)->assertCreated();
        $this->as('owner');$this->getJson($reviews)->assertOk()->assertJsonCount(2,'items');
        DB::table('media_recipient_grants_v1')->where('id',$parent->id)->update(['state'=>'revoked']);
        $this->as('outsider');
        $this->getJson($url.'/'.$g['grantId'])->assertStatus(410);
        $this->getJson($url.'/'.$v7['grantId'])->assertStatus(410);
        $this->as('recipient');$this->getJson($sourceUrl)->assertStatus(410);
        $this->as('owner');$this->getJson($reviews)->assertOk()->assertJsonCount(0,'items');
    }

    public function test_p2_photo_receipt_rejects_personal_grant_stale_policy_and_forgery():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $unscoped=$this->mediaAndGrant('photo');
        $url='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $this->as('recipient');
        $this->postJson($url,$this->signedP2PhotoSubmit($unscoped))
            ->assertForbidden(); // fake personal share is not a v2 scope
        $media=$this->signedP2PhotoGrantFixture();
        $submission=$this->signedP2PhotoSubmit($media);
        $bad=$submission;$bad['signature']=P::encode(random_bytes(64));
        $this->postJson($url,$bad)->assertUnauthorized();
        $payload=json_decode($submission['contract'],true);
        foreach([
            [...$payload,'kind'=>'video'],
            [...$payload,'kind'=>'audio'],
            [...$payload,'policyHash'=>str_repeat('f',64)],
            [...$payload,'mediaContractHash'=>str_repeat('f',64)],
            [...$payload,'assignmentId'=>(string)Str::uuid()],
            [...$payload,'captureContract'=>'forged'],
            [...$payload,'version'=>2],
        ] as $invalid){
            $invalid['submissionId']=(string)Str::uuid();
            $invalid['operationId']=(string)Str::uuid();
            $raw=$this->signed('recipient',
                'pb3.assignment-media-submit.v3',$invalid);
            $status=$this->postJson($url,$raw)->status();
            $this->assertContains($status,[401,403,404,409,422]);
        }
        DB::table('media_recipient_grants_v1')->where('id',$media['grantId'])
            ->update(['assignment_id'=>null]);
        $this->postJson($url,$submission)->assertForbidden();
        $this->assertDatabaseCount('assignment_media_submissions_v1',0);
        $this->assertDatabaseCount('safe_assignment_editorial_links_v1',0);
        $this->assertDatabaseCount('media_recipient_grants_v1',2);
    }

    private function mediaAndGrant(string $kind):array
    {
        $contributor=$this->people['recipient']['account'];
        $owner=$this->people['owner']['account'];
        $id=(string)Str::uuid();
        $grantId=(string)Str::uuid();
        $mediaHash=hash('sha256',random_bytes(40));
        DB::table('media_files_v1')->insert([
            'id'=>$id,'account_id'=>$contributor,
            'device_id'=>$this->people['recipient']['device'],
            'operation_id'=>(string)Str::uuid(),
            'media_type'=>$kind,'state'=>'active',
            'expires_at'=>now()->addDay()->getTimestampMs(),
            'plain_bytes'=>256,'cipher_bytes'=>288,
            'contract_hash'=>$mediaHash,'contract_json'=>'{}',
            'signature'=>'fixture','receipt'=>'{}',
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        DB::table('media_recipient_grants_v1')->insert([
            'id'=>$grantId,'media_id'=>$id,
            'owner_account_id'=>$contributor,
            'recipient_account_id'=>$owner,
            'recipient_key_digest'=>str_repeat('a',64),
            'media_contract_hash'=>$mediaHash,
            'expires_at'=>now()->addHour()->getTimestampMs(),
            'state'=>'active','contract_hash'=>str_repeat('b',64),
            'contract_json'=>'{}','account_signature'=>'fixture',
            'created_at'=>now(),'updated_at'=>now(),
        ]);
        return ['id'=>$id,'grantId'=>$grantId,'hash'=>$mediaHash];
    }
    private function signedMediaSubmit(array $media,string $kind,
        ?int $policyRevision=null,?string $policyHash=null):array
    {
        $a=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        return $this->signed('recipient','pb3.assignment-media-submit.v1',[
            'version'=>1,'submissionId'=>(string)Str::uuid(),
            'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'contributorAccountId'=>$this->people['recipient']['account'],
            'mediaId'=>$media['id'],'mediaGrantId'=>$media['grantId'],
            'mediaContractHash'=>$media['hash'],
            'policyRevision'=>$policyRevision??(int)$a->policy_revision,
            'policyHash'=>$policyHash??hash('sha256',
                $a->latest_policy_contract??$a->contract_json),
            'kind'=>$kind,
        ]);
    }

    public function test_media_submission_requires_explicit_v3_signed_policy_and_live_grant():void
    {
        $this->createAssignment();
        $invite=$this->invite();
        $this->accept($invite);
        $video=$this->mediaAndGrant('video');
        $url='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $raw=$this->signedMediaSubmit($video,'video');
        $this->as('recipient');
        $this->postJson($url,$raw)->assertUnprocessable(); // v1 photo-only root has no media revision

        $this->as('owner');
        $policy=$this->signedMediaPolicyV3(['photo','video','audio']);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/policy',$policy)
            ->assertOk()->assertJsonPath('policyRevision',2);
        // An outdated v1 policy amendment must never silently downgrade
        // user permissions or erase capture requirements.
        $old=$this->signedGoalPolicy('owner',2,31);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/policy',$old)
            ->assertConflict();

        $this->as('recipient');
        $this->postJson($url,$raw)->assertUnprocessable(); // stale photo-only revision
        $valid=$this->signedMediaSubmit($video,'video');
        $other=$this->otherAssignmentForScope();
        DB::table('media_recipient_grants_v1')->where('id',$video['grantId'])
            ->update(['assignment_id'=>$other]);
        $this->postJson($url,$valid)->assertForbidden();
        DB::table('media_recipient_grants_v1')->where('id',$video['grantId'])
            ->update(['assignment_id'=>$this->assignmentId]);
        // Remove only the synthetic sibling fixture; indexed assignment
        // assertions below must still target the original signed assignment.
        DB::table('assignment_records_v1')->where('id',$other)->delete();
        $this->postJson($url,$valid)->assertCreated()
            ->assertJsonPath('unchanged',false);
        $this->postJson($url,$valid)->assertOk()
            ->assertJsonPath('unchanged',true); // lost ACK

        $audio=$this->mediaAndGrant('audio');
        $validAudio=$this->signedMediaSubmit($audio,'audio');
        $this->postJson($url,$validAudio)->assertCreated();
        $this->as('owner');
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedPhotoCount',0)
            ->assertJsonPath('items.0.confirmedVideoCount',1)
            ->assertJsonPath('items.0.confirmedAudioCount',1);
        $this->getJson($url)->assertOk()->assertJsonCount(2,'items');
        DB::table('assignment_invites_v1')
            ->where('assignment_id',$this->assignmentId)
            ->where('recipient_account_id',$this->people['recipient']['account'])
            ->update(['state'=>'pending']);
        $this->getJson($url)->assertOk()->assertJsonPath('items',[]);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedVideoCount',0)
            ->assertJsonPath('items.0.confirmedAudioCount',0);
        DB::table('assignment_invites_v1')
            ->where('assignment_id',$this->assignmentId)
            ->where('recipient_account_id',$this->people['recipient']['account'])
            ->update(['state'=>'accepted']);
        $this->getJson($url)->assertOk()->assertJsonCount(2,'items');
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedVideoCount',1)
            ->assertJsonPath('items.0.confirmedAudioCount',1);
        $this->as('outsider');
        $this->getJson($url)->assertNotFound();

        DB::table('media_recipient_grants_v1')
            ->where('id',$video['grantId'])->update(['state'=>'revoked']);
        $this->as('owner');
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedVideoCount',0)
            ->assertJsonPath('items.0.confirmedAudioCount',1);
        $this->getJson($url)->assertJsonCount(1,'items');
        $this->as('recipient');
        $this->postJson($url,$valid)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->assertDatabaseHas('media_files_v1',[
            'id'=>$video['id'],'state'=>'active',
        ]);
        $this->assertDatabaseCount('assignment_media_submissions_v1',2);
    }

    public function test_media_submission_rejects_wrong_type_revoked_grant_and_forged_signature():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $this->as('owner');
        $policy=$this->signedMediaPolicyV3(['photo','video']);
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/policy',$policy)
            ->assertOk();
        $video=$this->mediaAndGrant('video');
        $audio=$this->mediaAndGrant('audio');
        $url='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $this->as('recipient');
        $audioInput=$this->signedMediaSubmit($audio,'audio');
        $this->postJson($url,$audioInput)->assertConflict();
        $videoInput=$this->signedMediaSubmit($video,'video');
        $fake=$videoInput;
        $fake['signature']=P::encode(random_bytes(64));
        $this->postJson($url,$fake)->assertUnauthorized();
        DB::table('media_recipient_grants_v1')
            ->where('id',$video['grantId'])->update(['state'=>'revoked']);
        $this->postJson($url,$videoInput)->assertForbidden();
        DB::table('media_recipient_grants_v1')
            ->where('id',$video['grantId'])->update(['state'=>'active']);
        DB::table('media_files_v1')->where('id',$video['id'])
            ->update(['contract_hash'=>str_repeat('e',64)]);
        $this->postJson($url,$videoInput)->assertConflict();
        $this->assertDatabaseCount('assignment_media_submissions_v1',0);
    }


    private function signedRecordedSubmission(
        array $media,string $kind,array $changes=[]
    ):array
    {
        $a=DB::table('assignment_records_v1')
            ->where('id',$this->assignmentId)->first();
        $hash=hash('sha256',$a->latest_policy_contract);
        $now=now()->getTimestampMs();
        $accepted=(int)DB::table('assignment_policy_events_v1')
            ->where('assignment_id',$this->assignmentId)
            ->where('to_revision',$a->policy_revision)
            ->value('occurred_at_ms');
        $start=max((int)$a->starts_at,$accepted,$now-1000);
        $finish=max($now,$start+1000);
        $proof=array_merge([
            'version'=>1,'assignmentId'=>$this->assignmentId,
            'ownerAccountId'=>$this->people['owner']['account'],
            'contributorAccountId'=>$this->people['recipient']['account'],
            'policyRevision'=>(int)$a->policy_revision,
            'policyHash'=>$hash,
            'mediaId'=>$media['id'],'mediaContractHash'=>$media['hash'],
            'mediaType'=>$kind,
            'startedAt'=>$start,'finishedAt'=>$finish,
        ],$changes);
        $signedCapture=$this->signed('recipient',
            'pb3.assignment-media-capture.v1',$proof);
        return $this->signed('recipient','pb3.assignment-media-submit.v2',[
            'version'=>2,'submissionId'=>(string)Str::uuid(),
            'operationId'=>(string)Str::uuid(),
            'assignmentId'=>$this->assignmentId,
            'contributorAccountId'=>$this->people['recipient']['account'],
            'mediaId'=>$media['id'],'mediaGrantId'=>$media['grantId'],
            'mediaContractHash'=>$media['hash'],
            'policyRevision'=>(int)$a->policy_revision,'policyHash'=>$hash,
            'kind'=>$kind,
            'captureContract'=>$signedCapture['contract'],
            'captureSignature'=>$signedCapture['signature'],
        ]);
    }

    public function test_signed_v2_recording_links_exact_media_policy_and_stable_ack():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $this->as('owner');
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/policy',
            $this->signedMediaPolicyV3(['photo','video','audio']))->assertOk();
        $media=$this->mediaAndGrant('video');
        $url='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $this->as('recipient');
        $valid=$this->signedRecordedSubmission($media,'video');
        $this->postJson($url,$valid)->assertCreated()
            ->assertJsonPath('unchanged',false);
        $this->postJson($url,$valid)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->assertDatabaseHas('assignment_media_submissions_v1',[
            'media_id'=>$media['id'],
            'capture_contract_json'=>json_decode($valid['contract'],true)['captureContract'],
        ]);
        $this->as('owner');
        $this->getJson($url)->assertOk()
            ->assertJsonPath('items.0.capturedInAssignment',true)
            ->assertJsonPath('items.0.mediaId',$media['id']);
        $this->getJson('/assignments/v1')
            ->assertJsonPath('items.0.confirmedVideoCount',1);
        DB::table('media_recipient_grants_v1')->where('id',$media['grantId'])
            ->update(['state'=>'revoked']);
        $this->getJson($url)->assertJsonPath('items',[]);
        $this->as('recipient');
        $this->postJson($url,$valid)->assertOk()
            ->assertJsonPath('unchanged',true);
        $this->assertDatabaseHas('media_files_v1',[
            'id'=>$media['id'],'state'=>'active',
        ]);
    }

    public function test_recording_v2_rejects_cross_policy_wrong_media_and_tampered_capture_signature():void
    {
        $this->createAssignment();
        $this->accept($this->invite());
        $this->as('owner');
        $this->postJson('/assignments/v1/'.$this->assignmentId.'/policy',
            $this->signedMediaPolicyV3(['photo','video']))->assertOk();
        $media=$this->mediaAndGrant('video');
        $this->as('recipient');
        $url='/assignments/v1/'.$this->assignmentId.'/media-submissions';
        $wrongId=$this->signedRecordedSubmission($media,'video',[
            'mediaId'=>(string)Str::uuid(),
        ]);
        $this->postJson($url,$wrongId)->assertConflict();
        $wrongHash=$this->signedRecordedSubmission($media,'video',[
            'mediaContractHash'=>str_repeat('f',64),
        ]);
        $this->postJson($url,$wrongHash)->assertConflict();
        $wrongPolicy=$this->signedRecordedSubmission($media,'video',[
            'policyRevision'=>1,
        ]);
        $this->postJson($url,$wrongPolicy)->assertUnprocessable(); // malformed signed proof revision
        $foreign=$this->signedRecordedSubmission($media,'video',[
            'assignmentId'=>(string)Str::uuid(),
        ]);
        $this->postJson($url,$foreign)->assertUnprocessable();
        $future=$this->signedRecordedSubmission($media,'video',[
            'startedAt'=>now()->addMinutes(10)->getTimestampMs(),
            'finishedAt'=>now()->addMinutes(11)->getTimestampMs(),
        ]);
        $this->postJson($url,$future)->assertUnprocessable();
        $long=$this->signedRecordedSubmission($media,'video',[
            'startedAt'=>now()->subMinutes(10)->getTimestampMs(),
            'finishedAt'=>now()->getTimestampMs(),
        ]);
        $this->postJson($url,$long)->assertUnprocessable();
        $tampered=$this->signedRecordedSubmission($media,'video');
        $data=json_decode($tampered['contract'],true);
        $data['captureSignature']=P::encode(random_bytes(64));
        $tampered=$this->signed('recipient',
            'pb3.assignment-media-submit.v2',$data);
        $this->postJson($url,$tampered)->assertUnauthorized();
        $this->assertDatabaseCount('assignment_media_submissions_v1',0);
    }

    public function test_owner_only_participant_roster_is_bounded_signed_and_authoritative():void
    {
        $this->createAssignment();
        $inviteId=$this->invite();
        $url='/assignments/v1/'.$this->assignmentId.'/participants';
        $this->as('recipient');
        $this->getJson($url)->assertNotFound(); // accepted member is not owner
        $this->as('outsider');
        $this->getJson($url)->assertNotFound(); // no recipient-graph disclosure
        $this->as('owner');
        $first=$this->getJson($url)->assertOk()
            ->assertJsonCount(1,'items')
            ->assertJsonPath('items.0.inviteId',$inviteId)
            ->assertJsonPath('items.0.recipientAccountId',$this->people['recipient']['account'])
            ->assertJsonPath('items.0.role','contributor')
            ->assertJsonPath('items.0.state','pending')
            ->assertJsonPath('items.0.expired',false)
            ->assertJsonPath('nextCursor',null)->json();
        $this->assertIsInt($first['serverNowMs']);
        $this->assertSame(
            $this->people['owner']['account'],
            json_decode($first['items'][0]['contract'],true)['ownerAccountId'],
        );
        $this->assertSame(
            $this->people['recipient']['account'],
            json_decode($first['items'][0]['contract'],true)['recipientAccountId'],
        );
        $this->assertNotEmpty($first['items'][0]['signature']);
        $this->getJson($url.'?after='.$inviteId)->assertOk()
            ->assertJsonPath('items',[])
            ->assertJsonPath('nextCursor',null);
        $this->getJson($url.'?after=not-a-uuid')->assertStatus(422);
        $this->accept($inviteId);
        $this->as('owner');
        $this->getJson($url)->assertOk()
            ->assertJsonPath('items.0.state','accepted')
            ->assertJsonPath('items.0.expired',false);
        $this->as('recipient');
        $this->getJson($url)->assertNotFound();
    }
}
