cmake_minimum_required(VERSION 3.20)

project(gezel_sandbox LANGUAGES C)

find_package(Threads REQUIRED)

add_executable(gezel-sandbox src/main.c)
target_compile_features(gezel-sandbox PRIVATE c_std_11)
target_compile_options(gezel-sandbox PRIVATE -Wall -Wextra -Wpedantic -O2)
# The self-test starts a thread to prove --deny-processes still allows them.
target_link_libraries(gezel-sandbox PRIVATE Threads::Threads)
# Linked against the system C library like every other engine (not
# statically: a static glibc would carry LGPL relinking terms into the
# release). It needs nothing past the release's glibc 2.38 floor.

include(CTest)
if(BUILD_TESTING)
  add_test(NAME sandbox-self-test COMMAND gezel-sandbox --self-test)
  add_test(NAME sandbox-features COMMAND gezel-sandbox --features)
  set_tests_properties(sandbox-features PROPERTIES PASS_REGULAR_EXPRESSION
    "^deny-net\ndeny-sockets\ndeny-processes\ndeny-signals\nlandlock\nlimits\nreap\n$")
  # The forward-compatibility promise: a rule this build lacks, or no rule
  # at all, is refused rather than run unconfined.
  add_test(NAME sandbox-refuses-unknown-rules COMMAND gezel-sandbox --deny-files -- true)
  set_tests_properties(sandbox-refuses-unknown-rules PROPERTIES WILL_FAIL TRUE)
  add_test(NAME sandbox-requires-a-rule COMMAND gezel-sandbox -- true)
  set_tests_properties(sandbox-requires-a-rule PROPERTIES WILL_FAIL TRUE)
  add_test(NAME sandbox-refuses-a-relative-path COMMAND gezel-sandbox --read tmp -- true)
  set_tests_properties(sandbox-refuses-a-relative-path PROPERTIES WILL_FAIL TRUE)
  add_test(NAME sandbox-refuses-a-rule-without-its-value COMMAND gezel-sandbox --read -- true)
  set_tests_properties(sandbox-refuses-a-rule-without-its-value PROPERTIES WILL_FAIL TRUE)
  # The exit codes callers read a limit from. They are not in --self-test,
  # which the package runs on people's computers: reaching a CPU limit takes
  # seconds of processor time.
  add_test(NAME sandbox-cpu-limit-exits-152 COMMAND sh -c
    "\"$1\" --reap --cpu-seconds 1 -- yes >/dev/null\ntest $? -eq 152"
    sh $<TARGET_FILE:gezel-sandbox>)
  add_test(NAME sandbox-cpu-limit-kills-what-ignores-it COMMAND sh -c
    "trap '' XCPU\n\"$1\" --reap --cpu-seconds 1 -- yes >/dev/null\ntest $? -eq 137"
    sh $<TARGET_FILE:gezel-sandbox>)
  add_test(NAME sandbox-file-limit-exits-153 COMMAND sh -c
    "\"$1\" --reap --file-bytes 4096 -- yes >file-limit.out\ntest $? -eq 153"
    sh $<TARGET_FILE:gezel-sandbox>)
  set_tests_properties(sandbox-cpu-limit-exits-152 sandbox-cpu-limit-kills-what-ignores-it
    sandbox-file-limit-exits-153 PROPERTIES TIMEOUT 60)
endif()
