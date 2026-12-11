# CLI contract smoke test for xmedia-composer.
# Verifies usage error exit code (2) and missing-input failure exit code (1)
# without requiring a live RTMP server or GUI session.

cmake_policy(SET CMP0054 NEW)

execute_process(
    COMMAND "${COMPOSER_BIN}"
    OUTPUT_VARIABLE stdout_usage
    ERROR_VARIABLE stderr_usage
    RESULT_VARIABLE res_usage)

if(NOT res_usage EQUAL 2)
  message(FATAL_ERROR "expected usage exit code 2, got ${res_usage}\nstderr: ${stderr_usage}")
endif()
if(NOT stderr_usage MATCHES "usage: xmedia-composer")
  message(FATAL_ERROR "expected usage banner on stderr, got: ${stderr_usage}")
endif()

execute_process(
    COMMAND "${COMPOSER_BIN}"
            --input "${CMAKE_CURRENT_BINARY_DIR}/nonexistent-input-smoke.mp4"
            --out "${CMAKE_CURRENT_BINARY_DIR}/nonexistent-output-smoke.flv"
    OUTPUT_VARIABLE stdout_bad
    ERROR_VARIABLE stderr_bad
    RESULT_VARIABLE res_bad)

if(NOT res_bad EQUAL 1)
  message(FATAL_ERROR "expected failure exit code 1 on missing input, got ${res_bad}\nstderr: ${stderr_bad}")
endif()
if(NOT stderr_bad MATCHES "cannot open input")
  message(FATAL_ERROR "expected 'cannot open input' diagnostic, got: ${stderr_bad}")
endif()

message(STATUS "xmedia-composer CLI contract OK")
