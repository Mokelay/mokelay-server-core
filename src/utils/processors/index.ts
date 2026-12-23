import {crdtMergeProcessor} from './crdt_merge.js'
import {crdtDiffProcessor} from './crdt_diff.js'
import {crdtResetProcessor} from './crdt_reset.js'
import { contentBlockProjectionProcessor } from './content_block_projection.js'
import { contentTextProjectionProcessor } from './content_text_projection.js'
import { rangeMergeProcessor } from './range_merge.js'
import { treeInspectProcessor } from './tree_inspect.js'
import { treeReindexProcessor } from './tree_reindex.js'
import { treePatchProcessor } from './tree_patch.js'
import { textMatchProcessor } from './text_match.js'
import { arrayJoinProcessor } from './array_join.js'
import { timeAvailabilityProcessor } from './time_availability.js'
import { timeRangeProcessor } from './time_range.js'
import { recurrenceExpandProcessor } from './recurrence_expand.js'
import { domainNormalizeProcessor } from './domain_normalize.js'
import { timezoneCheckProcessor } from './timezone_check.js'
import { arrayUniqueProcessor } from './array_unique.js'
import { scheduleCalculateProcessor } from './schedule_calculate.js'
import { graphCheckProcessor } from './graph_check.js'
import { urlQueryProcessor } from './url_query.js'
import { datetimeDiffProcessor } from './datetime_diff.js'
import { arrayHistogramProcessor } from './array_histogram.js'
import { arrayFlattenProcessor } from './array_flatten.js'
import { arraySortProcessor } from './array_sort.js'
import { apiJsonWhenPublishedProcessor } from './api_json_when_published.js'
import { canonicalJsonProcessor } from './canonical_json.js'
import { jsonParseProcessor } from './json_parse.js'
import { csvParseProcessor } from './csv_parse.js'
import { compareProcessor } from './compare.js'
import { urlPathProcessor } from './url_path.js'
import { contactNormalizeProcessor } from './contact_normalize.js'
import { policyEvaluateProcessor } from './policy_evaluate.js'
import { stringSliceProcessor } from './string_slice.js'
import { binaryCodecProcessor } from './binary_codec.js'
import { booleanValueProcessor } from './boolean_value.js'
import { decimalFixedProcessor } from './decimal_fixed.js'
import { defaultValueProcessor } from './default_value.js'
import { emailCheckProcessor } from './email_check.js'
import { envValueProcessor } from './env_value.js'
import { eqProcessor } from './eq.js'
import { equalsProcessor } from './equals.js'
import { hashCheckProcessor } from './hash_check.js'
import { hashMakeProcessor } from './hash_make.js'
import { integerAddProcessor } from './integer_add.js'
import { isNotNullProcessor } from './is_not_null.js'
import { isNullProcessor } from './is_null.js'
import { maxProcessor } from './max.js'
import { minProcessor } from './min.js'
import { notNullProcessor } from './not_null.js'
import { numberCheckProcessor } from './number_check.js'
import { regexProcessor } from './regex.js'
import { stringArrayCheckProcessor } from './string_array_check.js'
import { trimProcessor } from './trim.js'
import { type ProcessorExecutor } from './shared.js'
import { digestProcessor } from './digest.js'
import { datetimeNormalizeProcessor } from './datetime_normalize.js'
import { schemaCheckProcessor } from './schema_check.js'
import { arrayMapProcessor } from './array_map.js'
import { objectMergeProcessor } from './object_merge.js'
import { arrayFilterProcessor } from './array_filter.js'
import { arraySliceProcessor } from './array_slice.js'

export const processorExecutors: Record<string, ProcessorExecutor> = {
  crdt_merge: crdtMergeProcessor,
  crdt_diff: crdtDiffProcessor,
  crdt_reset: crdtResetProcessor,
  content_block_projection: contentBlockProjectionProcessor,
  content_text_projection: contentTextProjectionProcessor,
  range_merge: rangeMergeProcessor,
  tree_inspect: treeInspectProcessor,
  tree_reindex: treeReindexProcessor,
  tree_patch: treePatchProcessor,
  text_match: textMatchProcessor,
  array_join: arrayJoinProcessor,
  array_slice: arraySliceProcessor,
  domain_normalize: domainNormalizeProcessor,
  timezone_check: timezoneCheckProcessor,
  array_unique: arrayUniqueProcessor,
  graph_check: graphCheckProcessor,
  schedule_calculate: scheduleCalculateProcessor,
  url_query: urlQueryProcessor,
  datetime_diff: datetimeDiffProcessor,
  array_histogram: arrayHistogramProcessor,
  array_flatten: arrayFlattenProcessor,
  array_sort: arraySortProcessor,
  canonical_json: canonicalJsonProcessor,
  json_parse: jsonParseProcessor,
  csv_parse: csvParseProcessor,
  compare: compareProcessor,
  url_path: urlPathProcessor,
  binary_codec: binaryCodecProcessor,
  contact_normalize: contactNormalizeProcessor,
  policy_evaluate: policyEvaluateProcessor,
  string_slice: stringSliceProcessor,
  array_map: arrayMapProcessor,
  object_merge: objectMergeProcessor,
  array_filter: arrayFilterProcessor,
  schema_check: schemaCheckProcessor,
  digest: digestProcessor,
  time_range: timeRangeProcessor,
  time_availability: timeAvailabilityProcessor,
  recurrence_expand: recurrenceExpandProcessor,
  datetime_normalize: datetimeNormalizeProcessor,
  trim: trimProcessor,
  integer_add: integerAddProcessor,
  decimal_fixed: decimalFixedProcessor,
  is_not_null: isNotNullProcessor,
  is_null: isNullProcessor,
  not_null: notNullProcessor,
  email_check: emailCheckProcessor,
  number_check: numberCheckProcessor,
  eq: eqProcessor,
  equals: equalsProcessor,
  default_value: defaultValueProcessor,
  env_value: envValueProcessor,
  api_json_when_published: apiJsonWhenPublishedProcessor,
  boolean_value: booleanValueProcessor,
  min: minProcessor,
  max: maxProcessor,
  regex: regexProcessor,
  string_array_check: stringArrayCheckProcessor,
  hash_make: hashMakeProcessor,
  hash_check: hashCheckProcessor,
}
