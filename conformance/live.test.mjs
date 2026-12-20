// Checks that need a running instance. They are skipped unless both
// OPENGEWERK_BASE_URL and OPENGEWERK_TOKEN are set, so CI stays green while no
// implementation exists yet.
//
// Run against a real instance:
//   OPENGEWERK_BASE_URL=https://betrieb.example/api/kanzlei/v1 \
//   OPENGEWERK_TOKEN=<token with every read scope> \
//   npm run test:live
//
// OPENGEWERK_INVITATION_CODES adds the handshake. It takes three codes nobody
// used yet, separated by commas, and locks every connection it makes with them.
// A check that fails before that leaves its connection open.
//
// The suite never writes to locked data. It only creates records it can
// recognise again, and it marks them through the Idempotency-Key.

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  contract, declaredScopes, operations, parametersOf, validator, validate,
} from './contract.mjs'

const baseUrl = process.env.OPENGEWERK_BASE_URL
const token = process.env.OPENGEWERK_TOKEN
const scopelessToken = process.env.OPENGEWERK_TOKEN_WITHOUT_SCOPES
const invitations = (process.env.OPENGEWERK_INVITATION_CODES ?? '').split(',').filter(Boolean)

const skip = baseUrl && token
  ? false
  : 'set OPENGEWERK_BASE_URL and OPENGEWERK_TOKEN to run the live suite'

const ajv = validator()

/** One request against the instance under test. */
async function call(path, options = {}) {
  const { method = 'GET', headers = {}, body } = options
  // A destructuring default would put the token back exactly where a check wants
  // none, so `bearer: undefined` has to keep meaning "send no token at all".
  const bearer = 'bearer' in options ? options.bearer : token
  const response = await fetch(new URL(baseUrl + path), {
    method,
    headers: {
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let payload
  try {
    payload = text ? JSON.parse(text) : undefined
  } catch {
    payload = undefined
  }
  return { status: response.status, headers: response.headers, payload, text }
}

/**
 * Query parameters the contract marks as required, filled with usable values.
 * The names come from the contract itself, so a renamed parameter shows up as a
 * failing check instead of a quietly dropped one.
 */
function requiredQuery(operation) {
  const today = new Date().toISOString().slice(0, 10)
  const values = {
    from: `${today.slice(0, 4)}-01-01`,
    to: today,
    as_of: today,
  }
  const query = new URLSearchParams()
  for (const parameter of parametersOf(operation)) {
    if (parameter.in !== 'query' || !parameter.required) continue
    const value = values[parameter.name]
    if (value === undefined) {
      throw new Error(`the live suite has no value for the required parameter ${parameter.name}`)
    }
    query.set(parameter.name, value)
  }
  const suffix = query.toString()
  return suffix ? `?${suffix}` : ''
}

test('every GET endpoint of the contract exists', { skip }, async () => {
  for (const { path, method, operation } of operations()) {
    if (method !== 'get' || path.includes('{')) continue
    const { status } = await call(path + requiredQuery(operation))
    assert.notEqual(status, 404, `GET ${path} answers 404, the endpoint is missing`)
    assert.ok(status < 500, `GET ${path} answers ${status}`)
  }
})

test('a missing required parameter is answered with 400', { skip }, async () => {
  const affected = operations().filter(({ method, operation }) =>
    method === 'get' && parametersOf(operation).some((p) => p.in === 'query' && p.required))
  assert.ok(affected.length > 0, 'the contract has no required query parameter left to check')
  for (const { path } of affected) {
    const { status, payload } = await call(path)
    assert.equal(status, 400, `GET ${path} without its required parameters answers ${status}`)
    assert.ok(payload?.code, `GET ${path}: the error object carries no code`)
  }
})

test('a request without a token is answered with 401', { skip }, async () => {
  const { status } = await call('/periods', { bearer: undefined })
  assert.equal(status, 401)
})

test('a missing scope is answered with 403 and names the scope', { skip: skip || (scopelessToken ? false : 'set OPENGEWERK_TOKEN_WITHOUT_SCOPES') }, async () => {
  const { status, payload } = await call('/journal', { bearer: scopelessToken })
  assert.equal(status, 403, 'a missing scope must not be answered with 404')
  assert.ok(payload?.scope, 'the error object must name the missing scope')
})

test('list responses match their schema', { skip }, async () => {
  const listEndpoints = [
    ['/periods', 'period.schema.json'],
    ['/journal', 'journal-entry.schema.json'],
    ['/accounts', 'account.schema.json'],
    ['/balances', 'balance.schema.json'],
    ['/open-items', 'open-item.schema.json'],
    ['/access-log', 'access-log-entry.schema.json'],
  ]
  for (const [path, schemaFile] of listEndpoints) {
    const operation = operations().find((o) => o.path === path && o.method === 'get').operation
    const { status, payload } = await call(path + requiredQuery(operation))
    assert.equal(status, 200, `GET ${path} answers ${status}`)
    assert.ok(Array.isArray(payload?.items), `GET ${path} returns no items array`)
    for (const item of payload.items.slice(0, 20)) {
      const { valid, errors } = validate(ajv, schemaFile, item)
      assert.ok(valid, `GET ${path}: ${errors.join(', ')}`)
    }
  }
})

test('an unchanged state is answered with 304', { skip }, async () => {
  const operation = operations().find((o) => o.path === '/accounts').operation
  const first = await call('/accounts' + requiredQuery(operation))
  const etag = first.headers.get('etag')
  assert.ok(etag, 'GET /accounts sends no ETag')
  const second = await call('/accounts' + requiredQuery(operation), {
    headers: { 'If-None-Match': etag },
  })
  assert.equal(second.status, 304)
})

test('the same Idempotency-Key does not create a second record', { skip }, async (t) => {
  const key = `conformance-${Date.now()}`
  const body = {
    subject: 'Conformance test',
    body: 'Created by the conformance suite, no answer needed.',
    reference: { type: 'period', id: 'conformance' },
  }
  const first = await call('/inquiries', { method: 'POST', body, headers: { 'Idempotency-Key': key } })
  // An instance that only answers the reading endpoints gives nobody the scope.
  if (first.status === 403) {
    assert.equal(first.payload?.scope, 'write:comments', 'the refusal must name the scope')
    t.skip('the token lacks write:comments')
    return
  }
  assert.equal(first.status, 201)
  const second = await call('/inquiries', { method: 'POST', body, headers: { 'Idempotency-Key': key } })
  assert.ok([200, 201].includes(second.status), `repeat answers ${second.status}`)
  assert.equal(second.payload?.id, first.payload?.id, 'the repeat created a second record')
})

test('every call shows up in the access log', { skip }, async () => {
  const marker = `/accounts?probe=${Date.now()}`
  await call(marker)
  const { payload } = await call('/access-log')
  const found = (payload?.items ?? []).some((entry) => entry.path?.includes('probe='))
  assert.ok(found, 'the probing call is missing from the access log')
})

test('the access log says who asked, as the hub named it', { skip }, async () => {
  const asked = { 'X-Request-Id': `conformance-${Date.now()}`, 'X-OpenGewerk-User': 'user-17' }
  await call('/accounts', { headers: asked })
  const { payload } = await call('/access-log')
  const entry = (payload?.items ?? []).find((each) => each.request_id === asked['X-Request-Id'])
  assert.equal(entry?.user_reference, 'user-17')
})

/** One request for a token, as a form. */
async function askForToken(fields) {
  const response = await fetch(new URL(`${baseUrl}/token`), {
    method: 'POST',
    body: new URLSearchParams(fields),
  })
  return { status: response.status, headers: response.headers, payload: await response.json() }
}

const skipHandshake = skip
  || (invitations.length >= 3 ? false : 'set OPENGEWERK_INVITATION_CODES to three fresh codes')

async function refused(fields, error = 'invalid_grant') {
  const { status, payload } = await askForToken(fields)
  assert.deepEqual([status, payload.error], [400, error])
}

async function redeemed(code) {
  const answer = await askForToken({ grant_type: 'authorization_code', code })
  assert.equal(answer.status, 200, 'the invitation is not taken')
  return answer
}

const renewal = (pair) => ({ grant_type: 'refresh_token', refresh_token: pair.refresh_token })

async function renewed(pair) {
  const { status, payload } = await askForToken(renewal(pair))
  assert.equal(status, 200, `the renewal answers ${status}`)
  return payload
}

const works = async (pair) => (await call('/access-log', { bearer: pair.access_token })).status

test('an invitation becomes a token, and a token is renewed', { skip: skipHandshake }, async () => {
  const [invitation] = invitations

  await refused({ grant_type: 'password', code: invitation }, 'unsupported_grant_type')
  await refused({ grant_type: 'authorization_code' }, 'invalid_request')
  await refused({ grant_type: 'authorization_code', code: 'NOT-A-CODE' })

  // As somebody types it.
  const { headers, payload: first } = await redeemed(` ${invitation.toLowerCase()} `)
  assert.equal(headers.get('cache-control'), 'no-store')
  const check = ajv.compile(contract.components.schemas.TokenResponse)
  assert.ok(check(first), JSON.stringify(check.errors))
  const unknown = first.scope.split(' ').filter((scope) => !declaredScopes().includes(scope))
  assert.deepEqual(unknown, [], 'the answer names scopes the contract does not know')
  assert.equal(await works(first), 200)

  // The answer got lost: the same renewal again, and the old pair still works.
  const lost = await renewed(first)
  assert.equal(await works(first), 200)
  const second = await renewed(first)
  assert.equal(await works(lost), 401, 'two new pairs are open at once')
  assert.equal(await works(second), 200)
  assert.equal(await works(first), 401, 'the old pair outlives the first use of the new one')

  // A spent refresh token can only be a copy, however old it is: the connection is locked.
  const third = await renewed(second)
  assert.equal(await works(third), 200)
  await refused(renewal(first))
  assert.equal(await works(third), 401, 'a copied refresh token leaves the connection open')
  await refused(renewal(third))
})

test('a renewal counts as use, and a pair that was replaced locks', { skip: skipHandshake }, async () => {
  const { payload: first } = await redeemed(invitations[1])
  // Renewed by the clock, without a request in between. The answer gets lost, so once more.
  const second = await renewed(first)
  const replaced = await renewed(second)
  const third = await renewed(second)
  assert.equal(await works(first), 401, 'the old pair outlives a renewal with the new one')
  assert.equal(await works(third), 200)
  await refused(renewal(replaced))
  assert.equal(await works(third), 401, 'the copy of a replaced pair leaves the connection open')
})

test('an invitation that comes twice locks what came of it', { skip: skipHandshake }, async () => {
  const { payload: first } = await redeemed(invitations[2])
  assert.equal(await works(first), 200)
  await refused({ grant_type: 'authorization_code', code: invitations[2] })
  assert.equal(await works(first), 401, 'two know the code, and the connection stays open')
})

test('the instance names the contract version it serves', { skip }, async () => {
  const operation = operations().find((o) => o.path === '/periods').operation
  const { headers } = await call('/periods' + requiredQuery(operation))
  const served = headers.get('x-opengewerk-api-version')
  assert.ok(served, 'the header X-OpenGewerk-Api-Version is missing')
  const [servedMajor] = served.split('.')
  const [expectedMajor] = contract.info.version.split('.')
  assert.equal(servedMajor, expectedMajor, `instance serves ${served}, contract is ${contract.info.version}`)
})

test('an incompatible major version is answered with 409', { skip }, async () => {
  const operation = operations().find((o) => o.path === '/periods').operation
  const { status } = await call('/periods' + requiredQuery(operation), {
    headers: { 'X-OpenGewerk-Api-Version': '99.0.0' },
  })
  assert.equal(status, 409, 'an unreadable version must not be answered with data')
})

test('below 1.0.0 the minor decides the same question', { skip }, async () => {
  // The major is 0 on both sides until the contract is stable, so comparing it
  // alone compares nothing while the contract may change in every minor.
  const [major, minor] = contract.info.version.split('.')
  if (major !== '0') return

  const operation = operations().find((o) => o.path === '/periods').operation
  const path = '/periods' + requiredQuery(operation)
  const other = `0.${Number(minor) + 1}.0`

  const stale = await call(path, { headers: { 'X-OpenGewerk-Api-Version': other } })
  assert.equal(stale.status, 409, `${other} is a different contract than 0.${minor}.x`)

  const own = await call(path, {
    headers: { 'X-OpenGewerk-Api-Version': contract.info.version },
  })
  assert.notEqual(own.status, 409, 'its own version must go through')
})
