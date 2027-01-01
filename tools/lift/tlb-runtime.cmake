# Build the two freestanding ELF helpers as data for the translator.
# Include the exact compiler output and options in the library identity.
find_program(LIFT_TLB_CLANG NAMES clang-${LLVM_VERSION_MAJOR} clang REQUIRED)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${LIFT_TLB_CLANG}")
set(header "${CMAKE_CURRENT_BINARY_DIR}/tlb-runtime.inc")
file(WRITE "${header}" "")
string(APPEND manifest "memory tlb\n")
foreach(arch IN ITEMS x64 arm64)
  if(arch STREQUAL "arm64")
    set(cpu --target=aarch64-linux-gnu -march=armv8-a -mno-outline-atomics)
  else()
    set(cpu --target=x86_64-linux-gnu -march=x86-64)
  endif()
  set(flags ${cpu} -O3 -fPIC -ffreestanding -fno-stack-protector
    -fno-asynchronous-unwind-tables -fno-builtin -fno-jump-tables)
  set(obj "${CMAKE_CURRENT_BINARY_DIR}/tlb-${arch}.o")
  execute_process(COMMAND "${LIFT_TLB_CLANG}" ${flags} "-I${BLINK_BUILT}"
    -c tlb.c -o "${obj}" WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
    RESULT_VARIABLE rc)
  if(NOT rc STREQUAL "0")
    message(FATAL_ERROR "Cannot build ${arch} TLB runtime")
  endif()
  file(SHA256 "${obj}" hash)
  string(JOIN " " options ${flags})
  string(APPEND manifest "tlb-${arch}.o ${hash} ${options}\n")
  file(READ "${obj}" bytes HEX)
  string(REGEX REPLACE "(..)" "0x\\1," bytes "${bytes}")
  file(APPEND "${header}" "static const unsigned char tlb_${arch}[] = {${bytes}};\n")
endforeach()
