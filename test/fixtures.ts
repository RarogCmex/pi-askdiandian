/**
 * Recorded askdiandian (Dots) gateway bodies, byte-identical to
 * research/providers/askdiandian/raw/* (live rerun 2026-11-26). Never
 * hand-edit: every string is the exact recorded file content, so a
 * transcription error cannot masquerade as a vendor behaviour. Each
 * constant names its source file in the comment.
 */

export const RECORDED_BODIES = {
  /** raw/resp/g01.body — GET /v1/models, no credential, HTTP 200 */
  MODELS_LISTING: '{"data":[{"id":"dots3-note-prev","owned_by":"system"}]}',
  /** raw/resp/k02.body — garbage api-key, HTTP 403 */
  KEY_NOT_ALLOWED: '{"title":"Request processing error","status":403,"detail":"The request could not be completed.","traceId":"19cd6b2971f6d53d74f30ff126c9f5df","error_type":"governance.dots_platform_key_not_allowed"}',
  /** HTTP status for {@link KEY_NOT_ALLOWED} */
  KEY_NOT_ALLOWED_STATUS: 403,
  /** raw/resp/k03.body — no credential at all, HTTP 401 */
  MISSING_KEY: '{"title":"Missing API key","status":401,"detail":"An API key is required.","traceId":"036a10da8d08708d925ebe17d8700584","error_type":"governance.missing_api_key"}',
  /** HTTP status for {@link MISSING_KEY} */
  MISSING_KEY_STATUS: 401,
  /** raw/resp3/a01.body — valid key sent only as Authorization: Bearer, real model, HTTP 404 */
  BEARER_ONLY_MISS: '{"title":"Invalid provider request","status":404,"detail":"The request is invalid. Check the request and try again.","traceId":"d84291340932a069fb25ee6b927a1206","error_type":"provider.client_bad_request"}',
  /** HTTP status for {@link BEARER_ONLY_MISS} */
  BEARER_ONLY_MISS_STATUS: 404,
  /** raw/resp/k04.body — valid key, impossible model id, HTTP 400 (key accepted) */
  MODEL_NOT_CONFIGURED: '{"title":"Model is not configured","status":400,"detail":"The requested model is not available.","traceId":"30b5d8f8c455411328f3d45ddb735ea0","error_type":"gateway.model_not_configured"}',
  /** HTTP status for {@link MODEL_NOT_CONFIGURED} */
  MODEL_NOT_CONFIGURED_STATUS: 400,
  /** raw/resp/k01.body — valid key, empty body, HTTP 400 (auth passed, body rejected) */
  BAD_REQUEST: '{"title":"Invalid provider request","status":400,"detail":"The request is invalid. Check the request and try again.","traceId":"88521d52d1d3e33682a15c85af3717e8","error_type":"provider.client_bad_request"}',
  /** HTTP status for {@link BAD_REQUEST} */
  BAD_REQUEST_STATUS: 400,
  /** raw/resp/c02.body — TPM burst, HTTP 429 */
  TPM_LIMIT: '{"title":"API key TPM limit exceeded","status":429,"detail":"The request rate limit has been exceeded. Please try again later.","traceId":"4a1c5e75a577e637b61ea6c2241e46d0","error_type":"governance.tpm_limit_exceeded"}',
  /** HTTP status for {@link TPM_LIMIT} */
  TPM_LIMIT_STATUS: 429,
  /** raw/resp3/st01.body — stream:true on chat, HTTP 404 envelope */
  STREAM_REJECTED: '{"title":"Invalid provider request","status":404,"detail":"The request is invalid. Check the request and try again.","traceId":"3d0f229ca0f5caee25ef0f30ceadce59","error_type":"provider.client_bad_request"}',
  /** HTTP status for {@link STREAM_REJECTED} */
  STREAM_REJECTED_STATUS: 404,
  /** raw/resp/k11.body — impossible id on /v1/messages, HTTP 403 */
  KEY_MODEL_NOT_BOUND: '{"title":"API key is not bound to this model","status":403,"detail":"This API key is not authorized for the requested model.","traceId":"c6ce6ece463a15b186b4441a927ba0ba","error_type":"key_model_not_bound"}',
  /** HTTP status for {@link KEY_MODEL_NOT_BOUND} */
  KEY_MODEL_NOT_BOUND_STATUS: 403,
  /** raw/resp/k10.body — empty body on /v1/messages, HTTP 500 */
  UNKNOWN_500: '{"title":"Unknown provider error","status":500,"detail":"The request could not be completed.","traceId":"04ec5aab5f7190b0da90ffa9affdc97c","error_type":"provider.unknown"}',
  /** HTTP status for {@link UNKNOWN_500} */
  UNKNOWN_500_STATUS: 500,
  /** raw/resp2/r01.body — chat 200, thinking default ON, max_tokens 8 all spent on reasoning */
  CHAT_THINKING_ON: '{"id":"8394190c5ad09acc","choices":[{"index":0,"finish_reason":"length","message":{"role":"assistant","reasoning_content":"The user says \\"Say OK\\". I"}}],"created":1795713853,"model":"dots3_note","object":"chat.completion","system_fingerprint":"","usage":{"prompt_tokens":15,"completion_tokens":8,"total_tokens":23}}',
  /** raw/resp2/r03.body — chat 200 with enable_thinking:false, visible content */
  CHAT_THINKING_OFF: '{"id":"98bac1b268445f6c","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"OK."}}],"created":1795713976,"model":"dots3_note","object":"chat.completion","system_fingerprint":"","usage":{"prompt_tokens":18,"completion_tokens":3,"total_tokens":21}}',
  /** raw/resp2/r05.body — reasoning_effort:"low" accepted but inert (reasoning still on) */
  CHAT_EFFORT_INERT: '{"id":"81263e348a057d40","choices":[{"index":0,"finish_reason":"length","message":{"role":"assistant","reasoning_content":"The user says \\"Say OK\\". This"}}],"created":1795714175,"model":"dots3_note","object":"chat.completion","system_fingerprint":"","usage":{"prompt_tokens":15,"completion_tokens":8,"total_tokens":23}}',
} as const;
