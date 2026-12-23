import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { authorizeOidc, exchangeOidc } from '../src/utils/federation/oidc.js'
import { it } from 'vitest'
it('validates actual OIDC token/JWKS exchange, PKCE, signatures and bounded claims without exposing tokens',async()=>{
const key = await generateKeyPair('RS256'), attacker = await generateKeyPair('RS256')
let mode = 'valid', requests = 0, profile
const secrets = { state: randomBytes(32).toString('base64url'), nonce: randomBytes(32).toString('base64url'), verifier: randomBytes(32).toString('base64url') }
const server = createServer(async (request, response) => {
  requests++; response.setHeader('content-type','application/json')
  if (request.url === '/jwks') { response.end(JSON.stringify({keys:[{...await exportJWK(key.publicKey),kid:'test',alg:'RS256',use:'sig'}]})); return }
  let body='';for await(const chunk of request)body+=chunk
  assert.equal(request.url,'/token'); assert.equal(request.method,'POST')
  const params=new URLSearchParams(body);assert.equal(params.get('code_verifier'),secrets.verifier);assert.equal(params.get('redirect_uri'),profile.redirectUri)
  assert.equal(Buffer.from(request.headers.authorization.slice(6),'base64').toString().split(':').map(decodeURIComponent).join(':'),'client:controlled-client-secret')
  if(mode==='redirect'){response.writeHead(302,{location:profile.issuer+'/forbidden'});response.end('{}');return}
  if(mode==='large'){response.end(JSON.stringify({data:'a'.repeat(40000)}));return}
  const now=Math.floor(Date.now()/1000),claims={iss:profile.issuer,aud:'client',sub:'case-sensitive-Subject',iat:now,exp:now+300,nonce:secrets.nonce,auth_time:now-30,amr:['pwd','otp'],acr:'controlled:mfa'}
  if(mode==='nonce')claims.nonce='wrong';if(mode==='audience')claims.aud='other';if(mode==='issuer')claims.iss='https://wrong.example.test';if(mode==='expired')claims.exp=now-10;if(mode==='stale_auth')claims.auth_time=now-400;if(mode==='future_iat')claims.iat=now+60
  const token=await new SignJWT(claims).setProtectedHeader({alg:'RS256',kid:'test'}).sign(mode==='signature'?attacker.privateKey:key.privateKey)
  response.end(JSON.stringify({token_type:'Bearer',access_token:'must-never-be-returned',id_token:token}))
})
await new Promise(done=>server.listen(0,'127.0.0.1',done))
const base='http://127.0.0.1:'+server.address().port
profile={protocol:'oidc',issuer:base,authorizationEndpoint:base+'/authorize',tokenEndpoint:base+'/token',jwksUri:base+'/jwks',redirectUri:'https://app.example.test/oidc/callback',clientId:'client',clientSecret:'controlled-client-secret',algorithms:['RS256'],loopbackTest:true}
const transport=async(url,init,maxBytes)=>{const response=await fetch(url,{...init,signal:AbortSignal.timeout(2000)});const reader=response.body.getReader();let size=0;const chunks=[];for(;;){const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>maxBytes){await reader.cancel();throw new Error('TOO_LARGE')}chunks.push(next.value)}return new Response(Buffer.concat(chunks),{status:response.status,headers:response.headers})}
try {
 const url=new URL(await authorizeOidc(profile,secrets,transport));assert.equal(url.searchParams.get('code_challenge_method'),'S256');assert.equal(url.searchParams.get('nonce'),secrets.nonce);assert.equal(requests,0)
 const result=await exchangeOidc(profile,secrets,'controlled-code',transport);assert.equal(result.subject,'case-sensitive-Subject');assert.equal(JSON.stringify(result).includes('access_token'),false)
 for(const failure of ['signature','nonce','audience','issuer','expired','stale_auth','future_iat','redirect','large']){mode=failure;await assert.rejects(exchangeOidc(profile,secrets,'controlled-code',transport))}

}finally{server.closeAllConnections();await new Promise(done=>server.close(done))}

},15000)
