import * as oidc from 'openid-client'
import type { ApprovedFederationProfile, FederationProof, FederationSecrets } from './types.js'

// The host supplies the approved tenant profile and pinned transport;
// authorization and durable replay are handled by the owning Fragments.
export function oidcConfiguration(profile: ApprovedFederationProfile, transport: ApprovedFederationProfile['fetch']) {
  if (profile.protocol !== 'oidc' || !profile.clientSecret || !profile.tokenEndpoint || !profile.jwksUri || !profile.authorizationEndpoint) throw new Error('OIDC_CONFIGURATION_INVALID')
  const endpoints = [profile.authorizationEndpoint, profile.tokenEndpoint, profile.jwksUri]
  for (const endpoint of [...endpoints, profile.issuer, profile.redirectUri]) {
    const url = new URL(endpoint)
    if (url.username || url.password || url.hash || (url.protocol !== 'https:' && !(profile.loopbackTest === true && url.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(url.hostname)))) throw new Error('OIDC_CONFIGURATION_INVALID')
  }
  if (!Array.isArray(profile.algorithms) || !profile.algorithms.length || profile.algorithms.some(alg => !['RS256','ES256','PS256'].includes(alg))) throw new Error('OIDC_CONFIGURATION_INVALID')
  const config = new oidc.Configuration({ issuer: profile.issuer, authorization_endpoint: profile.authorizationEndpoint, token_endpoint: profile.tokenEndpoint,
    jwks_uri: profile.jwksUri, id_token_signing_alg_values_supported: [...profile.algorithms], response_types_supported: ['code'] }, profile.clientId,
    { [oidc.clockTolerance]: 5 }, oidc.ClientSecretBasic(profile.clientSecret))
  if (profile.loopbackTest === true) oidc.allowInsecureRequests(config)
  oidc.enableNonRepudiationChecks(config)
  config[oidc.customFetch] = async (url, init) => {
    const value = String(url), method = init?.method?.toUpperCase() ?? 'GET'
    if (!((value === profile.tokenEndpoint && method === 'POST') || (value === profile.jwksUri && method === 'GET'))) throw new Error('OIDC_TARGET_NOT_APPROVED')
    if (init.body !== undefined && typeof init.body !== 'string' && !(init.body instanceof URLSearchParams)) throw new Error('OIDC_REQUEST_INVALID')
    return transport(value, { ...init, body: init.body, redirect: 'error' }, value === profile.jwksUri ? 65536 : 32768)
  }
  return config
}
export async function authorizeOidc(profile: ApprovedFederationProfile, secrets: FederationSecrets, transport: ApprovedFederationProfile['fetch']) {
  const config = oidcConfiguration(profile, transport)
  return oidc.buildAuthorizationUrl(config, { redirect_uri: profile.redirectUri, scope: 'openid', state: secrets.state, nonce: secrets.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(secrets.verifier), code_challenge_method: 'S256', max_age: '300', response_mode: 'query' }).href
}
export async function exchangeOidc(profile: ApprovedFederationProfile, secrets: FederationSecrets, code: string, transport: ApprovedFederationProfile['fetch']): Promise<FederationProof> {
  const config = oidcConfiguration(profile, transport), callback = new URL(profile.redirectUri)
  callback.searchParams.set('code', code); callback.searchParams.set('state', secrets.state)
  const tokens = await oidc.authorizationCodeGrant(config, callback, { expectedNonce: secrets.nonce, expectedState: secrets.state, pkceCodeVerifier: secrets.verifier, idTokenExpected: true, maxAge: 300 })
  const claims = tokens.claims(), now = Math.floor(Date.now() / 1000)
  if (!claims || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255 || !Number.isInteger(claims.iat) || claims.iat > now + 5 || claims.iat < now - 300
    || typeof claims.auth_time !== 'number' || !Number.isInteger(claims.auth_time) || claims.auth_time > now + 5 || claims.auth_time < now - 300
    || (claims.amr !== undefined && (!Array.isArray(claims.amr) || claims.amr.length > 20 || claims.amr.some(value => typeof value !== 'string' || value.length > 100)))
    || (claims.acr !== undefined && (typeof claims.acr !== 'string' || claims.acr.length > 100))) throw new Error('OIDC_CLAIMS_INVALID')
  return { issuer: claims.iss, subject: claims.sub, authTime: new Date(claims.auth_time * 1000).toISOString(), expiresAt: new Date(claims.exp * 1000).toISOString(),
    amr: (claims.amr as string[] | undefined) ?? [], acr: claims.acr ?? null }
}
