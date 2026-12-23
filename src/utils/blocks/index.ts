import { putObjectInputShape, executePutObjectBlock } from './putObject.js'
import { headObjectInputs, executeHeadObjectBlock } from './headObject.js'
import { deleteObjectInputs, executeDeleteObjectBlock } from './deleteObject.js'
import { objectOperationInputError, objectWriteInputError } from './object-operation-contract.js'
import { createBatchError } from './create-contract.js'
import { calculateTemplateSchema as createTemplateSchema } from '../orchestration-schema.js'
import { dnsLookupInputs, executeDnsLookupBlock } from './dnsLookup.js'
import { executeFederationCheckBlock, executeFederationAuthorizeBlock, executeFederationVerifyBlock, federationCheckInputs, federationAuthorizeInputs, federationVerifyInputs } from './federation.js'
import { currentTimeInputs, executeCurrentTimeBlock } from './currentTime.js'
import { callDbFunctionInputs, executeCallDbFunctionBlock } from './callDbFunction.js'
import { httpRequestInputs, executeHttpRequestBlock } from './httpRequest.js'
import { getObjectInputs, executeGetObjectBlock } from './getObject.js'
import { objectReadInputError } from './object-read-contract.js'
import { calculateTemplateSchema } from '../orchestration-schema.js'
import { type BlockDefinition, type BlockExecutor } from '../orchestration-schema.js'
import { executeAddSessionBlock } from './addSession.js'
import { executeAssertBlock } from './assert.js'
import { executeAssertUniqueBlock } from './assertUnique.js'
import { executeCascadeDeleteBlock } from './cascadeDelete.js'
import { executeCountBlock } from './count.js'
import { executeAggregateBlock, aggregateInputs } from './aggregate.js'
import { aggregateSelectionError } from './aggregate-contract.js'
import { executeCreateBlock, createInputs } from './create.js'
import { executeCreateSchemaBlock } from './createSchema.js'
import { executeDeleteBlock } from './delete.js'
import { executeDropSchemasBlock } from './dropSchemas.js'
import { executeFragmentBlock } from './executeFragment.js'
import { executeTreeQueryBlock, treeQueryInputs } from './treeQuery.js'
import { executeGithubCommitBlock } from './githubCommit.js'
import { executeGitlabCommitBlock } from './gitlabCommit.js'
import { gitCommitOutputKeys } from './gitShared.js'
import { executeListApifoxApisBlock } from './listApifoxApis.js'
import { executeListApifoxProjectsBlock } from './listApifoxProjects.js'
import { executeListBlock, listInputs } from './list.js'
import { executeLinkOAuthIdentityBlock } from './linkOAuthIdentity.js'
import { executeOpenAIBlock } from './openAI.js'
import { executeOAuthAuthorizeUrlBlock } from './oauthAuthorizeUrl.js'
import { executeOAuthCallbackBlock } from './oauthCallback.js'
import { executePageBlock } from './page.js'
import { executeReadBlock } from './read.js'
import { executeReadSessionBlock } from './readSession.js'
import { executeRemoveSessionBlock } from './removeSession.js'
import { executeRandomIdBlock } from './randomId.js'
import { executeRenderPageBlock } from './renderPage.js'
import { executeSaveJsonToR2Block } from './saveJsonToR2.js'
import { executeSchemaBlock } from './schema.js'
import { executeSendEmailBlock } from './sendEmail.js'
import { executeUpdateBlock } from './update.js'
import { updateMutationError } from './update-contract.js'
import { executeUpsertBlock, upsertInputs } from './upsert.js'
import { executeReadCookieBlock, executeReadCookiesBlock, executeSetCookieBlock, readCookieInputs, readCookiesInputs, setCookieInputs } from './cookies.js'
import { executeSecretCryptoBlock, secretCryptoInputs } from './secretCrypto.js'
import { executeVerifyTotpBlock, verifyTotpInputs } from './verifyTotp.js'

export const blockDefinitions: Readonly<Record<string, BlockDefinition>> = {
  putObject: { executor: executePutObjectBlock, allowedOutputs: ['sizeBytes', 'sha256', 'versionKey', 'etag', 'errorCode'], effect: 'external', inputSchema: putObjectInputShape, preflightInputs: input => objectWriteInputError(input, value => calculateTemplateSchema.safeParse(value).success), sensitiveInputs: ['providerRef', 'objectKey', 'sourceRef'], sensitiveOutputs: ['versionKey', 'etag'] },
  headObject: { executor: executeHeadObjectBlock, allowedOutputs: ['found', 'sizeBytes', 'versionKey', 'etag', 'contentType', 'errorCode'], effect: 'external', inputSchema: headObjectInputs, preflightInputs: input => objectOperationInputError(input, 'headObject', value => calculateTemplateSchema.safeParse(value).success), sensitiveInputs: ['providerRef', 'objectKey', 'versionKey'], sensitiveOutputs: ['versionKey', 'etag'] },
  deleteObject: { executor: executeDeleteObjectBlock, allowedOutputs: ['deleted', 'errorCode'], effect: 'external', inputSchema: deleteObjectInputs, preflightInputs: input => objectOperationInputError(input, 'deleteObject', value => calculateTemplateSchema.safeParse(value).success), sensitiveInputs: ['providerRef', 'objectKey', 'versionKey'] },
  dnsLookup: { executor: executeDnsLookupBlock, allowedOutputs: ['records', 'errorCode'], effect: 'external', inputSchema: dnsLookupInputs, sensitiveOutputs: ['records'] },
  federationCheck: { executor: executeFederationCheckBlock, inputSchema: federationCheckInputs, allowedOutputs: ['valid', 'redirectUri'], effect: 'external', sensitiveInputs: ['profile'] },
  federationAuthorize: { executor: executeFederationAuthorizeBlock, inputSchema: federationAuthorizeInputs, allowedOutputs: ['redirectUrl'], effect: 'external', sensitiveInputs: ['profile', 'secretReference'], sensitiveOutputs: ['redirectUrl'] },
  federationVerify: { executor: executeFederationVerifyBlock, inputSchema: federationVerifyInputs, allowedOutputs: ['valid', 'proof'], effect: 'external', sensitiveInputs: ['profile', 'secretReference', 'state', 'response'], sensitiveOutputs: ['proof'] },
  verifyTotp: { executor: executeVerifyTotpBlock, inputSchema: verifyTotpInputs, allowedOutputs: ['valid', 'step'], effect: 'pure', sensitiveInputs: ['code', 'credentialRef'] },
  httpRequest: { executor: executeHttpRequestBlock, allowedOutputs: ['status', 'data', 'errorCode'], effect: 'external', inputSchema: httpRequestInputs, sensitiveInputs: ['body'], sensitiveOutputs: ['data'] },
  getObject: { executor: executeGetObjectBlock, allowedOutputs: ['content', 'sizeBytes', 'sha256', 'versionKey', 'errorCode'], effect: 'external', inputSchema: getObjectInputs, preflightInputs: input => objectReadInputError(input, value => calculateTemplateSchema.safeParse(value).success), sensitiveInputs: ['providerRef', 'objectKey', 'versionKey'], sensitiveOutputs: ['content', 'versionKey'] },
  callDbFunction: { executor: executeCallDbFunctionBlock, allowedOutputs: ['data', 'datas'], requiresDatasource: true, effect: 'read', inputSchema: callDbFunctionInputs, sensitiveInputs: ['args'] },
  readCookies: { executor: executeReadCookiesBlock, allowedOutputs: ['items'], effect: 'http', inputSchema: readCookiesInputs, sensitiveOutputs: ['items'] },
  readCookie: { executor: executeReadCookieBlock, allowedOutputs: ['value'], effect: 'http', inputSchema: readCookieInputs, sensitiveOutputs: ['value'] },
  setCookie: { executor: executeSetCookieBlock, allowedOutputs: [], effect: 'http', inputSchema: setCookieInputs, sensitiveInputs: ['value'] },
  secretCrypto: { executor: executeSecretCryptoBlock, allowedOutputs: ['value', 'valid'], effect: 'pure', inputSchema: secretCryptoInputs, sensitiveInputs: ['data', 'signature'], sensitiveOutputs: ['value'] },
  currentTime: { executor: executeCurrentTimeBlock, inputSchema: currentTimeInputs, allowedOutputs: ['value'], effect: 'pure' },
  assert: { executor: executeAssertBlock, allowedOutputs: [] },
  list: { executor: executeListBlock, allowedOutputs: ['datas'], requiresDatasource: true, inputSchema: listInputs },
  treeQuery: { executor: executeTreeQueryBlock, inputSchema: treeQueryInputs, allowedOutputs: ['datas'], requiresDatasource: true, effect: 'read' },
  page: {
    executor: executePageBlock,
    allowedOutputs: ['datas', 'total', 'totalPages', 'page', 'pageSize', 'hasPreviousPage', 'hasNextPage'],
    requiresDatasource: true,
  },
  count: { executor: executeCountBlock, allowedOutputs: ['total'], requiresDatasource: true },
  aggregate: { executor: executeAggregateBlock, inputSchema: aggregateInputs, preflightInputs: inputs => aggregateSelectionError(inputs, true), allowedOutputs: ['datas'], requiresDatasource: true, effect: 'read' },
  read: { executor: executeReadBlock, allowedOutputs: ['data'], requiresDatasource: true },
  delete: { executor: executeDeleteBlock, allowedOutputs: ['affected'], requiresDatasource: true },
  cascadeDelete: {
    executor: executeCascadeDeleteBlock,
    allowedOutputs: ['affected', 'affectedByNode', 'totalAffected', 'collected'],
    requiresDatasource: true,
  },
  executeFragment: { executor: executeFragmentBlock, allowedOutputs: ['result'] },
  create: { executor: executeCreateBlock, inputSchema: createInputs, preflightInputs: inputs => createBatchError(inputs, value => createTemplateSchema.safeParse(value).success), allowedOutputs: ['uuid', 'affected'], requiresDatasource: true },
  createSchema: { executor: executeCreateSchemaBlock, allowedOutputs: ['schema', 'created', 'exists'], requiresDatasource: true },
  dropSchemas: { executor: executeDropSchemasBlock, allowedOutputs: ['schemas', 'dropped'], requiresDatasource: true },
  upsert: { executor: executeUpsertBlock, allowedOutputs: ['uuid', 'skipped'], requiresDatasource: true, inputSchema: upsertInputs },
  assertUnique: { executor: executeAssertUniqueBlock, allowedOutputs: [], requiresDatasource: true },
  update: { executor: executeUpdateBlock, preflightInputs: inputs => updateMutationError(inputs, true) ?? null, allowedOutputs: ['affected'], requiresDatasource: true },
  schema: { executor: executeSchemaBlock, allowedOutputs: ['tables'], requiresDatasource: true },
  addSession: { executor: executeAddSessionBlock, allowedOutputs: [] },
  removeSession: { executor: executeRemoveSessionBlock, allowedOutputs: [] },
  readSession: { executor: executeReadSessionBlock, allowedOutputs: ['value'] },
  randomId: { executor: executeRandomIdBlock, allowedOutputs: ['value'], sensitiveOutputs: ['value'] },
  renderPage: { executor: executeRenderPageBlock, allowedOutputs: ['html'] },
  sendEmail: { executor: executeSendEmailBlock, allowedOutputs: ['messageId', 'accepted', 'rejected'] },
  saveJsonToR2: {
    executor: executeSaveJsonToR2Block,
    allowedOutputs: ['key', 'directory', 'fileName', 'bucket', 'size', 'etag', 'skipped'],
  },
  oauthAuthorizeUrl: {
    executor: executeOAuthAuthorizeUrlBlock,
    allowedOutputs: ['redirectUrl', 'provider', 'state'],
  },
  oauthCallback: {
    executor: executeOAuthCallbackBlock,
    allowedOutputs: [
      'user',
      'isNewUser',
      'linkedIdentity',
      'requiresRegistration',
      'registration',
      'provider',
      'redirectUrl',
      'errorCode',
    ],
    requiresDatasource: true,
  },
  linkOAuthIdentity: {
    executor: executeLinkOAuthIdentityBlock,
    allowedOutputs: ['user', 'linkedIdentity'],
    requiresDatasource: true,
  },
  openAI: { executor: executeOpenAIBlock, allowedOutputs: ['result'] },
  listApifoxApis: { executor: executeListApifoxApisBlock, allowedOutputs: ['apis', 'count', 'openapi'] },
  listApifoxProjects: {
    executor: executeListApifoxProjectsBlock,
    allowedOutputs: ['projects', 'count', 'raw'],
  },
  githubCommit: { executor: executeGithubCommitBlock, allowedOutputs: gitCommitOutputKeys },
  gitlabCommit: { executor: executeGitlabCommitBlock, allowedOutputs: gitCommitOutputKeys },
}

export const allowedBlockOutputs = Object.fromEntries(
  Object.entries(blockDefinitions).map(([functionName, definition]) => [functionName, definition.allowedOutputs]),
) as Record<string, readonly string[]>

export const blockExecutors = Object.fromEntries(
  Object.entries(blockDefinitions).map(([functionName, definition]) => [functionName, definition.executor]),
) as Record<string, BlockExecutor>

export const databaseBlockFunctions = new Set(
  Object.entries(blockDefinitions)
    .filter(([, definition]) => definition.requiresDatasource)
    .map(([functionName]) => functionName),
)
