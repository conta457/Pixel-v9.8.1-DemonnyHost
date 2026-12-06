import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isOwnerInState,
  ownerDisplayJids
} from '../src/lib/owner-identities.js';

const short = '558199434137@s.whatsapp.net';
const long = '5581999434137@s.whatsapp.net';
const lid = '123456789012345@lid';

test('menu respeita o número configurado sem inventar um nono dígito', () => {
  const global = {
    ownerJids: [long],
    ownerAliases: { [long]: [long, short, lid] },
    identityLinks: { [lid]: [long, short] }
  };
  assert.deepEqual(ownerDisplayJids({ owners: ['8199434137'] }, global), [short]);
});

test('número configurado com 55 também é mantido exatamente', () => {
  assert.deepEqual(ownerDisplayJids({ owners: ['558199434137'] }, {}), [short]);
});

test('o alias com nono dígito continua reconhecido como dono no privado', () => {
  const global = {
    ownerJids: [short],
    ownerAliases: { [short]: [short, long, lid] },
    identityLinks: { [lid]: [long] }
  };
  assert.equal(isOwnerInState({ owners: ['558199434137'] }, global, [long]), true);
  assert.equal(isOwnerInState({ owners: ['558199434137'] }, global, [lid]), true);
});

test('donos diferentes continuam separados', () => {
  assert.deepEqual(
    ownerDisplayJids({ owners: ['558199434137', '5511987654321'] }, {}),
    [short, '5511987654321@s.whatsapp.net']
  );
});
