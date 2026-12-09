export type { CheckResult, WorkspaceLike } from './types.js';
export { type StepSniffName, runSniff } from './sniff.js';
export {
  type ClaimsGroundedOptions,
  type ClaimsGroundedResult,
  claimsGrounded,
  sourceListReferences,
} from './claims.js';
export { citedPathKey, cleanCitedPath, createCitedPathChecker } from './workspace-exists.js';
export {
  MIN_INLINE_JS_BYTES,
  detectTypeScriptOnlySyntax,
  detectUnclosedScript,
  extractInlineScripts,
  htmlCompleteSniff,
  htmlGameSniff,
  inlineJsBytes,
  validateScriptSyntax,
  type InlineScript,
  type ScriptValidation,
} from './html.js';
export {
  containsPattern,
  cssMinBytes,
  fileCountByExt,
  fileMinBytes,
  fileMinLines,
  frontmatterList,
  grepMatches,
  listedFiles,
  notContainsPattern,
  totalMinBytes,
} from './files.js';
export { compileGatePattern, type GatePatternResult } from './gate-pattern.js';
export { htmlAsMarkdown, htmlLinkDestinations } from './html-text.js';
export {
  IMG_EXT,
  findImageRefs,
  imageRefsResolve,
  resolveRelative,
  type ImageRefsReport,
} from './refs.js';
export { esmImports, standaloneJsParses } from './esm.js';
export {
  countDistinctMatches,
  jsonPathEquals,
  jsonValid,
  requireOrderedSections,
  type JsonPathEqualsResult,
  type JsonScalar,
} from './text.js';
export {
  citationsResolve,
  normalizeDigitGroups,
  valueGrounding,
  valuesSubsetOf,
  type CitationsResult,
  type GroundingFact,
  type GroundingResult,
  type ValuesSubsetResult,
  type ValuesSubsetSpec,
  normalizeInlineEmphasis,
  normalizeTypography,
} from './grounding.js';
export {
  securityReport,
  type SecurityReportOptions,
  type SecurityReportResult,
} from './security-report.js';
export {
  codebaseReviewReport,
  type CodebaseReviewReportOptions,
  type CodebaseReviewReportResult,
} from './codebase-review-report.js';
export {
  dataTableSniff,
  isRealIsoDate,
  parseCsv,
  parseMarkdownTable,
  recordSchema,
  tableShape,
  type CellType,
  csvShape,
  type CsvShapeResult,
  type CsvShapeSpec,
  type ParsedTable,
  type RecordFieldSpec,
  type RecordSchemaResult,
  type RecordSchemaSpec,
  type TableShapeResult,
  type TableShapeSpec,
} from './records.js';
export {
  namedEntitiesConsistent,
  readingLevel,
  unsupportedClaims,
  wordBand,
  type EntitiesResult,
  type EntitySpec,
  type ReadingLevelResult,
  type UnsupportedClaimPattern,
  type UnsupportedClaimViolation,
  type UnsupportedClaimsResult,
  type WordBandResult,
} from './prose.js';
export { wrapperReturnHint } from './runtime-hints.js';
export {
  checkFigures,
  extractMoneyAmounts,
  type FigureCheckOptions,
  type FigureCheckResult,
  type FigureFinding,
  type FigureFindingKind,
} from './figures.js';
export {
  markdownHeadingsMatch,
  type MarkdownHeadingsMatchResult,
} from './markdown.js';
export { explainSniff, type ExplainableSniff } from './sniff-explain.js';
export {
  MIN_JUDGE_EVIDENCE_SUBSTRING,
  buildJudgePrompt,
  parseJudgeVerdict,
  validateJudgeEvidence,
  type JudgeVerdict,
} from './judge.js';
export {
  planStructure,
  type PlanRow,
  type PlanStructureResult,
  type PlanStructureSpec,
} from './plan.js';
export {
  mergeCorpusCoverageShards,
  type CorpusCoverageLedger,
  type CorpusCoverageMergeResult,
  type CorpusCoverageShardInput,
} from './corpus-coverage.js';
export {
  PATCH_LINE_LEGEND,
  PR_CANDIDATE_TEXT_LIMIT,
  PR_FINDING_START_RE,
  formatLineRanges,
  generatedBatchObservations,
  generatedFileKind,
  numberUnifiedPatch,
  parsePatchRecord,
  parsePrVerificationCandidates,
  prFindingBlocks,
  prFindingWordingProblem,
  type GeneratedBatchFile,
  type GeneratedFileKind,
  type ParsedPatchRecord,
  type PatchLine,
  type PrFindingBlock,
  type PrFindingWordingProblem,
  type PrVerificationCandidate,
} from './pr-review.js';
export {
  PR_SUGGESTION_MAX_LINES,
  parsePrReviewFindings,
  parsePrReviewSuggestions,
  withoutPlacedSuggestions,
  type PrReviewFinding,
  type PrReviewSeverity,
  type PrReviewSuggestion,
} from './pr-review-report.js';
