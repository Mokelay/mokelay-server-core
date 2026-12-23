/** Federation parameters authorized by the host. No provider business state lives here. */
export type FederationProfileRequest = Readonly<{
  protocol: 'oidc' | 'saml'
  issuer: string
  clientId: string
  credentialRef?: string
  authorizationEndpoint?: string
  tokenEndpoint?: string
  jwksUri?: string
  ssoUrl?: string
  certificate?: string
}>
export type ApprovedFederationProfile = FederationProfileRequest & Readonly<{
  redirectUri: string
  algorithms: readonly ('RS256' | 'ES256' | 'PS256')[]
  /** Explicit private test service opt-in, unavailable to DSL configuration. */
  loopbackTest?: boolean
  clientSecret?: string
  /** Host pins the approved DNS address, TLS hostname, timeout and response size. */
  fetch: (url: string, init: RequestInit, maxResponseBytes: number) => Promise<Response>
}>
export type FederationProof = Readonly<{
  issuer: string
  subject: string
  authTime: string
  expiresAt: string
  amr: string[]
  acr: string | null
  assertionId?: string
}>
export type FederationSecrets = { state: string; nonce: string; verifier: string }
export type SamlRequest = { id: string; createdAt: string }
