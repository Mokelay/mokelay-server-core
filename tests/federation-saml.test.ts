import {execFileSync} from 'node:child_process'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {it} from 'vitest'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {inflateRawSync} from 'node:zlib'
import {SignedXml} from 'xml-crypto'
import {authorizeSaml,verifySaml} from '../src/utils/federation/saml.js'
it('validates signed SAML authorization and rejects wrong claims, wrapping, weak algorithms and XML entities',async()=>{
const directory=mkdtempSync(join(tmpdir(),'mokelay-saml-'));
try{
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-keyout',join(directory,'key.pem'),'-out',join(directory,'cert.pem'),'-days','1','-nodes','-subj','/CN=controlled-saml-test'],{stdio:'ignore'})
const key=readFileSync(join(directory,'key.pem')),cert=readFileSync(join(directory,'cert.pem'),'utf8')
const now=new Date().toISOString(),expire=new Date(Date.now()+240000).toISOString(),before=new Date(Date.now()-5000).toISOString()
const p={protocol:'saml',clientId:'https://sp.test/entity',issuer:'https://idp.test/issuer',redirectUri:'https://sp.test/acs',ssoUrl:'https://idp.test/sso',certificate:cert},request={id:'_'+randomUUID(),createdAt:now}
const x=v=>String(v).replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&apos;','"':'&quot;'}[c]))
function response(changes={}){const v={id:'_'+randomUUID(),assertionId:'_'+randomUUID(),issuer:p.issuer,audience:p.clientId,recipient:p.redirectUri,requestId:request.id,expires:expire,authTime:now,...changes};const xml=`<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${x(v.id)}" Version="2.0" IssueInstant="${now}" Destination="${p.redirectUri}" InResponseTo="${request.id}"><saml:Issuer>${x(v.issuer)}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status><saml:Assertion ID="${x(v.assertionId)}" Version="2.0" IssueInstant="${now}"><saml:Issuer>${x(v.issuer)}</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">Subject-CaSe</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${x(v.requestId)}" NotOnOrAfter="${x(v.expires)}" Recipient="${x(v.recipient)}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${before}" NotOnOrAfter="${x(v.expires)}"><saml:AudienceRestriction><saml:Audience>${x(v.audience)}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${x(v.authTime)}" SessionIndex="signed-session"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement></saml:Assertion></samlp:Response>`;return sign(sign(xml,'Assertion'),'Response')}
function sign(xml,local){const xpath=`//*[local-name(.)='${local}']`,s=new SignedXml({privateKey:key,publicCert:cert,signatureAlgorithm:'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',canonicalizationAlgorithm:'http://www.w3.org/2001/10/xml-exc-c14n#'});s.addReference({xpath,transforms:['http://www.w3.org/2000/09/xmldsig#enveloped-signature','http://www.w3.org/2001/10/xml-exc-c14n#'],digestAlgorithm:'http://www.w3.org/2001/04/xmlenc#sha256'});s.computeSignature(xml,{location:{reference:xpath+"/*[local-name(.)='Issuer']",action:'after'}});return s.getSignedXml()}
const encode=x=>Buffer.from(x).toString('base64'),url=new URL(await authorizeSaml(p,request,'safe-state'))
assert.equal(url.origin,'https://idp.test');assert.equal(url.searchParams.get('RelayState'),'safe-state');assert.match(inflateRawSync(Buffer.from(url.searchParams.get('SAMLRequest'),'base64')).toString(),new RegExp(request.id))
const valid=response(),result=await verifySaml(p,request,encode(valid));assert.equal(result.subject,'Subject-CaSe');assert.ok(result.assertionId)
for(const [name,doc] of Object.entries({issuer:response({issuer:'https://wrong.test'}),audience:response({audience:'https://wrong.test'}),recipient:response({recipient:'https://wrong.test'}),request:response({requestId:'_other'}),expiry:response({expires:new Date(Date.now()-60000).toISOString()}),stale:response({authTime:new Date(Date.now()-600000).toISOString()}),tamper:valid.replace('Subject-CaSe','Attacker'),dtd:'<!DOCTYPE Response [<!ENTITY x SYSTEM "file:///etc/passwd">]>'+valid,sha1:valid.replaceAll('rsa-sha256','rsa-sha1'),malformed:valid.replace('</saml:Subject>','</saml:Bad>'),duplicate:valid.replace('ID="', 'Id="_duplicate" ID="').replace('<saml:Assertion ', '<saml:Assertion Id="_duplicate" '),wrapped:valid.replace('</samlp:Response>','<saml:Assertion ID="_wrapped"/></samlp:Response>')})){await assert.rejects(()=>verifySaml(p,request,encode(doc)),undefined,name)}


}finally{rmSync(directory,{recursive:true,force:true})}
},15000)
