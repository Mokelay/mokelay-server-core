import { SAML, ValidateInResponseTo, type CacheProvider } from '@node-saml/node-saml'
import { DOMParser } from '@xmldom/xmldom'
import type { ApprovedFederationProfile, FederationProof, SamlRequest } from './types.js'
const P='urn:oasis:names:tc:SAML:2.0:protocol', A='urn:oasis:names:tc:SAML:2.0:assertion', D='http://www.w3.org/2000/09/xmldsig#'
const children=(node: Node, ns: string, name: string): Element[]=>Array.from(node.childNodes).filter((n): n is Element=>n.nodeType===1&&(n as Element).namespaceURI===ns&&(n as Element).localName===name)
const one=(node: Node, ns: string, name: string): Element=>{ const found=children(node,ns,name); if(found.length!==1)throw Error('SAML_STRUCTURE_INVALID'); return found[0]! }
function xmlParse(xml: string): Document{
 if(Buffer.byteLength(xml)>98304||/<!DOCTYPE|<!ENTITY|<\?[^x]|<\?xml-stylesheet/i.test(xml))throw Error('SAML_STRUCTURE_INVALID')
 const doc=new DOMParser({errorHandler:()=>{throw Error('SAML_STRUCTURE_INVALID')}}).parseFromString(xml,'text/xml'); let count=0; const ids=new Set()
 function walk(node: Node,depth: number): void{if(++count>2048||depth>32)throw Error('SAML_STRUCTURE_INVALID');if(node.nodeType===1){for(const a of Array.from((node as Element).attributes)){if(['ID','Id','id'].includes(a.localName)){if(!a.value||ids.has(a.value))throw Error('SAML_STRUCTURE_INVALID');ids.add(a.value)}}}for(const child of Array.from(node.childNodes??[]))walk(child,depth+1)}walk(doc,0);return doc
}
function cache(requestId: string, createdAt: string): CacheProvider{const entries=new Map<string,string>(requestId?[[requestId,createdAt]]:[]);return{async saveAsync(key,value){entries.set(key,value);return{value,createdAt:Date.now()}},async getAsync(key){return entries.get(key)??null},async removeAsync(key){const value=entries.get(key??'')??null;entries.delete(key??'');return value},async consumeAsync(key){return this.removeAsync(key)},async saveIfAbsentAsync(key,value){if(entries.has(key))return false;entries.set(key,value);return true}}}
function engine(p: ApprovedFederationProfile, request: SamlRequest){if(p.protocol!=='saml'||!p.certificate||!p.ssoUrl)throw Error('SAML_CONFIGURATION_INVALID');return new SAML({issuer:p.clientId,idpIssuer:p.issuer,callbackUrl:p.redirectUri,entryPoint:p.ssoUrl,idpCert:p.certificate,
 audience:p.clientId,wantAssertionsSigned:true,wantAuthnResponseSigned:true,validateInResponseTo:ValidateInResponseTo.always,rejectReplayedAssertions:true,
 acceptedClockSkewMs:5000,maxAssertionAgeMs:300000,requestIdExpirationPeriodMs:300000,cacheProvider:cache(request.id,request.createdAt),
 generateUniqueId:()=>request.id,signatureAlgorithm:'sha256',digestAlgorithm:'sha256',disableRequestedAuthnContext:true,forceAuthn:true})}
export async function authorizeSaml(p: ApprovedFederationProfile,request: SamlRequest,state: string){return engine(p,request).getAuthorizeUrlAsync(state,{})}
export async function verifySaml(p: ApprovedFederationProfile,request: SamlRequest,encoded: string): Promise<FederationProof>{
 if(typeof encoded!=='string'||encoded.length>131072||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)||encoded.length%4)throw Error('SAML_ENCODING_INVALID')
 const bytes=Buffer.from(encoded,'base64');if(bytes.toString('base64')!==encoded)throw Error('SAML_ENCODING_INVALID')
 const xml=new TextDecoder('utf-8',{fatal:true}).decode(bytes),doc=xmlParse(xml),root=doc.documentElement!
 if(root.namespaceURI!==P||root.localName!=='Response'||root.getAttribute('Destination')!==p.redirectUri||root.getAttribute('InResponseTo')!==request.id||!root.getAttribute('ID'))throw Error('SAML_RESPONSE_INVALID')
 if(doc.getElementsByTagNameNS(P,'Response').length!==1||doc.getElementsByTagNameNS(A,'Assertion').length!==1||doc.getElementsByTagNameNS(A,'EncryptedAssertion').length)throw Error('SAML_STRUCTURE_INVALID')
 const assertion=one(root,A,'Assertion'); for(const target of [root,assertion]){
  const issued=Date.parse(target.getAttribute('IssueInstant')??''); if(!Number.isFinite(issued)||issued>Date.now()+5000||issued<Date.now()-300000)throw Error('SAML_TIME_INVALID')
  if(one(target,A,'Issuer').textContent!==p.issuer)throw Error('SAML_ISSUER_INVALID')
  const signature=one(target,D,'Signature'),info=one(signature,D,'SignedInfo'),ref=one(info,D,'Reference')
  if(!target.getAttribute('ID')||ref.getAttribute('URI')!=='#'+target.getAttribute('ID'))throw Error('SAML_SIGNATURE_INVALID')
  if(!['http://www.w3.org/2001/04/xmldsig-more#rsa-sha256','http://www.w3.org/2001/04/xmldsig-more#rsa-sha384','http://www.w3.org/2001/04/xmldsig-more#rsa-sha512'].includes(one(info,D,'SignatureMethod').getAttribute('Algorithm')??''))throw Error('SAML_ALGORITHM_INVALID')
  if(!['http://www.w3.org/2001/04/xmlenc#sha256','http://www.w3.org/2001/04/xmldsig-more#sha384','http://www.w3.org/2001/04/xmlenc#sha512'].includes(one(ref,D,'DigestMethod').getAttribute('Algorithm')??''))throw Error('SAML_ALGORITHM_INVALID')
  if(one(info,D,'CanonicalizationMethod').getAttribute('Algorithm')!=='http://www.w3.org/2001/10/xml-exc-c14n#')throw Error('SAML_ALGORITHM_INVALID')
  const transforms=children(one(ref,D,'Transforms'),D,'Transform').map(n=>n.getAttribute('Algorithm')??'')
  if(transforms.length!==2||transforms[0]!=='http://www.w3.org/2000/09/xmldsig#enveloped-signature'||transforms[1]!=='http://www.w3.org/2001/10/xml-exc-c14n#')throw Error('SAML_ALGORITHM_INVALID')
 }
 const subject=one(assertion,A,'Subject'),confirmation=one(subject,A,'SubjectConfirmation'),data=one(confirmation,A,'SubjectConfirmationData'),conditions=one(assertion,A,'Conditions'),authn=one(assertion,A,'AuthnStatement')
 if(confirmation.getAttribute('Method')!=='urn:oasis:names:tc:SAML:2.0:cm:bearer'||data.getAttribute('Recipient')!==p.redirectUri||data.getAttribute('InResponseTo')!==request.id)throw Error('SAML_RECIPIENT_INVALID')
 const now=Date.now(),at=Date.parse(authn.getAttribute('AuthnInstant')??''),expires=Math.min(Date.parse(data.getAttribute('NotOnOrAfter')??''),Date.parse(conditions.getAttribute('NotOnOrAfter')??''))
 if(!Number.isFinite(at)||at>now+5000||at<now-300000||!Number.isFinite(expires)||expires<=now-5000||expires>at+305000)throw Error('SAML_TIME_INVALID')
 const {profile,loggedOut}=await engine(p,request).validatePostResponseAsync({SAMLResponse:encoded})
 if(loggedOut||!profile||typeof profile.nameID!=='string'||!profile.nameID||profile.nameID.length>255||profile.issuer!==p.issuer||profile.inResponseTo!==request.id||!profile.getAssertion)throw Error('SAML_CLAIMS_INVALID')
 // Only read claims from the SDK's verified assertion, never its unverified response accessor.
 const verified=profile.getAssertion().Assertion as { $?: { ID?: unknown }, AuthnStatement?: Array<{ AuthnContext?: Array<{ AuthnContextClassRef?: Array<{ _?: unknown }> }> }> },statements=verified.AuthnStatement
 if(typeof verified?.$?.ID!=='string'||statements?.length!==1)throw Error('SAML_CLAIMS_INVALID')
 const classes=statements[0].AuthnContext?.[0]?.AuthnContextClassRef
 if(classes?.length!==1||typeof classes[0]._!=='string'||classes[0]._.length>100)throw Error('SAML_CLAIMS_INVALID')
 return{issuer:profile.issuer,subject:profile.nameID,authTime:new Date(at).toISOString(),expiresAt:new Date(expires).toISOString(),amr:[],acr:classes[0]._,assertionId:verified.$.ID}
}
