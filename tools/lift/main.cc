#include "lift.h"
#ifdef LIFT_TLB_RUNTIME
#include "tlb-runtime.inc"
#include <llvm/ObjCopy/ConfigManager.h>
#include <llvm/ObjCopy/ObjCopy.h>
#include <llvm/Object/Binary.h>
#endif
#include <llvm/ADT/ScopeExit.h>
#include <llvm/ADT/StringExtras.h>
#include <llvm/IR/LegacyPassManager.h>
#include <llvm/IR/Verifier.h>
#include <llvm/MC/TargetRegistry.h>
#include <llvm/Object/ELF.h>
#include <llvm/Support/FileSystem.h>
#include <llvm/Support/MemoryBuffer.h>
#include <llvm/Support/Program.h>
#include <llvm/Support/SHA256.h>
#include <llvm/Support/TargetSelect.h>
#include <llvm/Target/TargetMachine.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstring>
#include <mutex>
#include <thread>
#ifdef LIFT_PRIVATE_INSTALL
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif
#include <filesystem>
#include <fstream>
#include <remill/BC/Util.h>
#endif
#include <sys/resource.h>
#include <stdexcept>
#include <sys/stat.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/file.h>

using namespace llvm;
using object::ELF64LEFile;

[[noreturn]] void fail(const Twine &message) {
  throw std::runtime_error(message.str());
}

template <typename T> static T checked(Expected<T> value) {
  if (!value) fail(toString(value.takeError()));
  return std::move(*value);
}

static std::unique_ptr<MemoryBuffer> readInput(StringRef path, uint64_t limit) {
  auto data = MemoryBuffer::getFile(path, false, false);
  if (!data) fail(path + ": " + data.getError().message());
  if ((*data)->getBufferSize() > limit) fail("input exceeds size limit");
  return std::move(*data);
}

static std::string digest(StringRef data) {
  return toHex(SHA256::hash(arrayRefFromStringRef(data)), true);
}

#ifdef LIFT_PRIVATE_INSTALL
static std::string privateLinker;

// Avoid charging the full linker image to the translator's peak RSS.
static std::string linkerDigest(const std::string &path) {
  std::ifstream input(path, std::ios::binary);
  if (!input) fail("cannot open installed linker");
  std::vector<char> chunk(65536);
  SHA256 hash;
  uint64_t size = 0;
  while (input) {
    input.read(chunk.data(), chunk.size());
    size += input.gcount();
    if (size > (512ull << 20)) fail("installed linker too large");
    hash.update(StringRef(chunk.data(), input.gcount()));
  }
  if (!input.eof() || input.bad()) fail("cannot read installed linker");
  return toHex(hash.final(), true);
}

static void checkInstall() {
#ifdef __APPLE__
  uint32_t size = 1024;
  std::vector<char> path(size);
  if (_NSGetExecutablePath(path.data(), &size)) {
    path.resize(size);
    if (_NSGetExecutablePath(path.data(), &size)) fail("cannot locate translator");
  }
  auto exe = std::filesystem::canonical(path.data());
#else
  auto exe = std::filesystem::read_symlink("/proc/self/exe");
#endif
  if (!exe.is_absolute()) fail("cannot locate translator");
  auto root = exe.parent_path();
  auto share = root / "share";
#ifdef __APPLE__
  privateLinker = (root / "clang22/bin/ld.lld").string();
#else
  privateLinker = (root / "ld.lld").string();
#endif
  auto bc = (share / "remill/22/semantics/amd64.bc").string();
  if (digest(readInput(bc, 16ull << 20)->getBuffer()) != LIFT_SEMANTIC_HASH)
    fail("installed semantics mismatch");
  if (linkerDigest(privateLinker) != LIFT_LINKER_HASH)
    fail("installed linker mismatch");
  if (digest(readInput((root / "translator.manifest").string(), 65536)->getBuffer()) != LIFT_BUILD)
    fail("installed translator manifest mismatch");
  remill::SetShareDirectory(share);
}
#endif

static uint32_t positiveDecimal(StringRef token) {
  uint32_t n;
  if (token.getAsInteger(10, n) || !n || token != std::to_string(n))
    fail("expected a positive decimal integer");
  return n;
}

// Admission uses measured peaks plus headroom for the next operation.
// It can refuse a publication after a transient peak. It is not an OS cap.
static uint64_t peakKiB(int who) {
  struct rusage usage{};
  if (getrusage(who, &usage)) fail("cannot measure memory use");
#ifdef __APPLE__
  return (uint64_t(usage.ru_maxrss) + 1023) / 1024;
#else
  return usage.ru_maxrss;
#endif
}

struct Budget {
  uint64_t limitKiB = 2048 * 1024;
  void check(StringRef stage, uint64_t workKiB = 0, uint64_t linkKiB = 0,
             uint32_t pc = 0) const {
    auto need = peakKiB(RUSAGE_SELF) + workKiB +
                std::max(linkKiB, peakKiB(RUSAGE_CHILDREN));
    if (need > limitKiB)
      fail(Twine("memory budget exceeded stage=") + stage + " pc=" + Twine(pc) +
           " required_kib=" + Twine(need) + " limit_kib=" + Twine(limitKiB));
  }
};

static Image parse(StringRef file, StringRef map, const Budget &budget,
                   MemoryMode memory,
                   std::vector<std::tuple<uint64_t, uint64_t, uint64_t>> &execSegs) {
  if (!file.starts_with("\177ELF\2\1")) fail("expected little-endian ELF64");
  auto elf = checked(ELF64LEFile::create(file));
  auto &header = elf.getHeader();
  if (header.e_machine != ELF::EM_X86_64 || header.e_type != ELF::ET_EXEC)
    fail("expected an x86-64 executable");
  auto headers = checked(elf.program_headers());
  Image image;
  image.memory = memory;
  image.guestHash = digest(file);
  image.mapHash = digest(map);
  if (!map.ends_with("\n") || map.split('\n').first != image.guestHash)
    fail("wrong guest digest or incomplete map");
  for (auto &p : headers) {
    if (p.p_offset > file.size() || p.p_filesz > file.size() - p.p_offset)
      fail("segment outside file");
    if (p.p_type == ELF::PT_LOAD &&
        (p.p_filesz > p.p_memsz || p.p_vaddr > UINT64_MAX - p.p_memsz))
      fail("invalid load range");
    if (p.p_type == ELF::PT_LOAD && (p.p_flags & ELF::PF_X) && p.p_filesz)
      execSegs.emplace_back(p.p_vaddr, p.p_vaddr + p.p_filesz, p.p_offset);
    if (p.p_type != ELF::PT_NOTE) continue;
    Error err = Error::success();
    for (auto note : elf.notes(p, err)) {
      if (note.getType() != ELF::NT_GNU_BUILD_ID || note.getName() != "GNU") continue;
      auto id = note.getDescAsStringRef(p.p_align == 8 ? 8 : 4);
      if (id.empty() || id.size() > 64 || !image.id.empty()) fail("invalid build ID");
      image.id = id;
    }
    if (err) fail(toString(std::move(err)));
  }
  if (image.id.empty()) fail("missing build ID");
  size_t off = image.id.data() - file.data();
  for (auto &p : headers) {
    if (p.p_type == ELF::PT_LOAD && (p.p_flags & ELF::PF_R) &&
        off >= p.p_offset && off + image.id.size() <= p.p_offset + p.p_filesz)
      image.idaddr = p.p_vaddr + (off - p.p_offset);
  }
  if (!image.idaddr) fail("build ID outside loaded image");

  map = map.split('\n').second;
  bool functions = map.consume_front("functions-v1\n");
  uint32_t last = 0;
  while (!map.empty()) {
    auto [line, rest] = map.split('\n');
    map = rest;
    auto [lo, tail] = line.split(' ');
    auto [hi, weight] = tail.split(' ');
    Block b{positiveDecimal(lo), positiveDecimal(hi), {}};
    if (tail.contains(' ')) b.weight = positiveDecimal(weight);
    if (b.pc < last || b.end <= b.pc || (!functions && b.end - b.pc > 15)) fail("invalid block range");
    if (image.blocks.size() == 65536) fail("too many ranges");
    for (auto &p : headers) {
      if (p.p_type != ELF::PT_LOAD || !p.p_memsz ||
          b.end <= p.p_vaddr || b.pc >= p.p_vaddr + p.p_memsz) continue;
      if (!b.bytes.empty() || b.pc < p.p_vaddr || b.end > p.p_vaddr + p.p_filesz ||
          (p.p_flags & 7) != (ELF::PF_R | ELF::PF_X))
        fail("block must lie in a single read-only executable segment");
      b.bytes = file.substr(p.p_offset + (b.pc - p.p_vaddr), b.end - b.pc);
    }
    if (b.bytes.empty()) fail("block outside executable segment");
    if (!functions && memory == MemoryMode::Registers) binding(b);  // Validate before publishing any batch.
    image.blocks.push_back(b);
    last = b.end;
  }
  if (image.blocks.empty()) fail("empty map");
  std::stable_sort(image.blocks.begin(), image.blocks.end(),
                   [](const Block &a, const Block &b) { return a.weight > b.weight; });
  if (functions) {
    auto regions = std::move(image.blocks);
    image.blocks.clear();
    budget.check("decode", 65536);
    if (memory == MemoryMode::Tlb) {
      expandTlbFunctions(image, file, regions, [&](size_t bytes, uint32_t pc) {
        budget.check("decode", 8192 + (bytes + 1023) / 1024, 0, pc);
      });
    } else {
      expandFunctions(image, regions, [&](size_t bytes, uint32_t pc) {
        budget.check("decode", 8192 + (bytes + 1023) / 1024, 0, pc);
      });
    }
  } else {
    for (size_t i = 0; i < image.blocks.size(); ++i)
      image.units.push_back({image.blocks[i], i, 1});
  }
  return image;
}

// Convert a scheduled prefix to publication order. After sorting, each
// unit's slice must still identify its own translated operations.
static void orderForPublication(Image &image) {
  std::sort(image.units.begin(), image.units.end(),
            [](const Unit &a, const Unit &b) { return a.region.pc < b.region.pc; });
  std::sort(image.blocks.begin(), image.blocks.end(),
            [](const Block &a, const Block &b) { return a.pc < b.pc; });
  size_t first = 0;
  uint32_t last = 0;
  for (auto &unit : image.units) {
    if (unit.region.pc < last || !unit.count || unit.count > image.blocks.size() - first ||
        image.blocks[first].pc < unit.region.pc ||
        image.blocks[first + unit.count - 1].end > unit.region.end)
      fail("invalid function coverage");
    unit.first = first;
    first += unit.count;
    last = unit.region.end;
  }
  if (first != image.blocks.size()) fail("uncovered operation");
}

static std::string compile(Module &m, TargetMachine &tm) {
  if (verifyModule(m, &errs())) fail("invalid IR");
  SmallVector<char, 4096> obj;
  raw_svector_ostream stream(obj);
  legacy::PassManager pm;
  if (tm.addPassesToEmitFile(pm, stream, nullptr, CodeGenFileType::ObjectFile))
    fail("cannot emit object");
  pm.run(m);
  return {obj.data(), obj.size()};
}

static void writeFile(StringRef path, StringRef data) {
  std::error_code ec;
  raw_fd_ostream f(path, ec);
  if (ec) fail(path + ": " + ec.message());
  f.write(data.data(), data.size());
  f.close();
  if (f.has_error()) {
    auto err = f.error();
    f.clear_error();
    fail(path + ": " + err.message() + " (" + Twine(data.size()) + " bytes)");
  }
}

static std::string keyFor(const Block &region, ArrayRef<Block> blocks,
                          StringRef target, MemoryMode memory, bool arm,
                          StringRef guestHash) {
  if (memory == MemoryMode::Tlb) {
    // Include guestHash so external jump-table bytes read outside region.bytes
    // can never alias across different guests.
    std::string key = std::string(LIFT_BUILD) + ":" + target.str() +
                      ":" + guestHash.str() +
                      ":generic:pic:tlb:" + (arm ? "aarch64-dmb" : "x86-tso") +
                      ":bits" + std::to_string(LIFT_TLB_BITS) + ":skew0:" +
                      std::to_string(region.pc) + ":";
    SHA256 body;
    body.update(region.bytes);
    return digest(key + toHex(body.final(), true));
  }
  // Include every skipped byte. Only values read from dedicated slots
  // may vary. Encode each boundary and slot type before the byte string.
  std::string key = std::string(LIFT_BUILD) + ":" + target.str() +
                    ":generic:pic:registers:skew0:";
  SHA256 body;
  size_t cursor = 0;
  for (auto &b : blocks) {
    auto op = binding(b);
    key += std::to_string(b.pc - region.pc) + (b.entry ? "+" : "-") +
           std::to_string(unsigned(op.form)) + ";";
    if (op.hasSlot()) {
      unsigned width = op.encodedSize();
      size_t end = b.end - region.pc;
      body.update(region.bytes.slice(cursor, end - width));
      body.update(StringRef("\0\0\0\0\0\0\0\0", width));
      cursor = end;
    }
  }
  body.update(region.bytes.drop_front(cursor));
  return digest(key + ":" + toHex(body.final(), true));
}

static std::string lookup(const std::string &path, const std::string &key) {
  struct stat st;
  if (lstat(path.c_str(), &st) || !S_ISREG(st.st_mode) || st.st_uid != geteuid() ||
      (st.st_mode & 077) || st.st_size <= 64 || st.st_size > (1 << 20)) return {};
  auto file = MemoryBuffer::getFile(path, false, false, true);
  if (!file) return {};
  auto data = (*file)->getBuffer();
  if (data.size() <= 64) return {};
  auto object = data.drop_front(64).str();
  return data.take_front(64) == digest(key + object) ? object : std::string();
}

static void install(const std::string &path, const std::string &key,
                    const std::string &obj) {
  std::string tmp = path + ".XXXXXX";
  int fd = mkstemp(tmp.data());
  if (fd < 0) fail("cannot create cache record");
  bool renamed = false;
  auto cleanup = scope_exit([&] { if (!renamed) unlink(tmp.c_str()); });
  raw_fd_ostream out(fd, true);
  out << digest(key + obj) << obj;
  out.close();
  if (out.has_error()) {
    out.clear_error();
    fail("cannot write cache record");
  }
  if (rename(tmp.c_str(), path.c_str())) fail("cannot install cache record");
  renamed = true;
}

static constexpr size_t kMaxTlbCacheRecord = 16u << 20;
static constexpr uint32_t kMaxTlbResumes = 65536;

static uint32_t readLE32(const char *p) {
  return uint32_t(uint8_t(p[0])) | (uint32_t(uint8_t(p[1])) << 8) |
         (uint32_t(uint8_t(p[2])) << 16) | (uint32_t(uint8_t(p[3])) << 24);
}

static void appendLE32(std::string &out, uint32_t v) {
  char b[4] = {char(v & 0xff), char((v >> 8) & 0xff),
               char((v >> 16) & 0xff), char((v >> 24) & 0xff)};
  out.append(b, 4);
}

// TLB cache format: digest(key + payload) || u32 nresumes || u32 resumes[nresumes] || obj
static bool lookupTlb(const std::string &path, const std::string &key,
                      std::string &obj, std::vector<uint32_t> &resumePcs) {
  int fd = open(path.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return false;
  auto closeFd = scope_exit([&] { close(fd); });
  struct stat st;
  if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_uid != geteuid() ||
      (st.st_mode & 077) || st.st_size <= 68 ||
      uint64_t(st.st_size) > kMaxTlbCacheRecord)
    return false;
  auto file = MemoryBuffer::getOpenFile(sys::fs::convertFDToNativeFile(fd),
                                        path, st.st_size, false, true);
  if (!file) return false;
  auto data = (*file)->getBuffer();
  if (data.size() <= 68) return false;
  auto payload = data.drop_front(64);
  if (data.take_front(64) != digest(key + payload.str())) return false;
  uint32_t nresumes = readLE32(payload.data());
  if (nresumes > kMaxTlbResumes) return false;
  size_t headerSize = 4 + size_t(nresumes) * 4;
  if (payload.size() <= headerSize) return false;
  resumePcs.clear();
  resumePcs.reserve(nresumes);
  for (uint32_t i = 0; i < nresumes; ++i)
    resumePcs.push_back(readLE32(payload.data() + 4 + size_t(i) * 4));
  obj = payload.drop_front(headerSize).str();
  return true;
}

static void installTlb(const std::string &path, const std::string &key,
                       const std::string &obj,
                       const std::vector<uint32_t> &resumePcs) {
  if (resumePcs.size() > kMaxTlbResumes) fail("too many resume entries for cache");
  std::string payload;
  payload.reserve(4 + resumePcs.size() * 4 + obj.size());
  appendLE32(payload, uint32_t(resumePcs.size()));
  for (uint32_t r : resumePcs) appendLE32(payload, r);
  payload.append(obj);
  if (64 + payload.size() > kMaxTlbCacheRecord) return;
  std::string tmp = path + ".XXXXXX";
  int fd = mkstemp(tmp.data());
  if (fd < 0) fail("cannot create cache record");
  bool renamed = false;
  auto cleanup = scope_exit([&] { if (!renamed) unlink(tmp.c_str()); });
  raw_fd_ostream out(fd, true);
  out << digest(key + payload) << payload;
  out.close();
  if (out.has_error()) {
    out.clear_error();
    fail("cannot write cache record");
  }
  if (rename(tmp.c_str(), path.c_str())) fail("cannot install cache record");
  renamed = true;
}

struct Options {
  Budget budget;
  std::string cache;
  std::string tlbObj;
  MemoryMode memory = MemoryMode::Registers;
  uint32_t batch = 0, maxNew = 0, maxFunctions = 0, jobs = 1;
};

static void requirePrivate(const std::string &path) {
  struct stat st;
  if (lstat(path.c_str(), &st) || !S_ISDIR(st.st_mode) ||
      st.st_uid != geteuid() || (st.st_mode & 077))
    fail("expected a private directory");
}

struct Progress {
  size_t hits = 0, built = 0, published = 0;
};

static Triple targetTriple(StringRef name) {
  if (name == "linux-x64") return Triple("x86_64-unknown-linux");
  if (name == "linux-arm64") return Triple("aarch64-unknown-linux");
  if (name == "netbsd-x64") return Triple("x86_64-unknown-netbsd");
  if (name == "netbsd-arm64") return Triple("aarch64-unknown-netbsd");
  fail("unsupported target");
}

#ifdef LIFT_TLB_RUNTIME
// Transform the verified image itself, including on relocated installs with
// no external strip tool. Keep the input mapping intact until writing ends.
static void stripRuntime(MemoryBuffer &input, const std::string &library) {
  auto binary = checked(object::createBinary(input.getMemBufferRef()));
  objcopy::ConfigManager config;
  std::string temp = library + ".stripped";
  config.Common.InputFilename = library;
  config.Common.OutputFilename = temp;
  config.Common.StripAll = true;
  std::error_code ec;
  raw_fd_ostream out(temp, ec);
  if (ec) fail(ec.message());
  auto err = objcopy::executeObjcopyOnBinary(config, *binary, out);
  out.close();
  bool failed = out.has_error();
  out.clear_error();
  if (err) fail(toString(std::move(err)));
  if (failed || rename(temp.c_str(), library.c_str())) fail("cannot strip TLB library");
}
#endif

static void translate(const Image &image, StringRef target, std::string output,
                      const Options &options, Progress &progress,
                      StringRef fileBytes,
                      const std::vector<std::tuple<uint64_t, uint64_t, uint64_t>> &execSegs) {
  const auto &cache = options.cache;
  if (!cache.empty()) requirePrivate(cache);
  int lock = -1;
  auto unlock = scope_exit([&] { if (lock >= 0) close(lock); });
  if (options.batch) {
    requirePrivate(output);
    lock = open((output + "/.writer").c_str(), O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB)) fail("cannot lock snapshot directory");
    output += "/" + digest(image.guestHash + image.mapHash + LIFT_BUILD + target.str());
  }
  auto triple = targetTriple(target);
  const bool arm = triple.getArch() == Triple::aarch64;
  InitializeAllTargetInfos();
  InitializeAllTargets();
  InitializeAllTargetMCs();
  InitializeAllAsmPrinters();
  InitializeAllAsmParsers();
  std::string err;
  auto backend = TargetRegistry::lookupTarget(triple, err);
  if (!backend) fail(err);
  std::unique_ptr<TargetMachine> tm(backend->createTargetMachine(
      triple, "generic", "", TargetOptions(), Reloc::PIC_));
  if (!tm) fail("target unavailable");
  LLVMContext ctx;
  SmallString<256> absolute(output);
  if (sys::fs::make_absolute(absolute)) fail("invalid output path");
  std::string dir = absolute.str().str() + ".tmp.XXXXXX";
  if (!mkdtemp(dir.data())) fail("cannot create temporary directory");
  auto cleanup = scope_exit([&] { sys::fs::remove_directories(dir); });
  auto library = dir + "/library.so", response = dir + "/objects.rsp";
  std::string files;
  uint64_t objectBytes = 0;
  auto &budget = options.budget;
  auto add = [&](std::string name, StringRef data) {
    auto file = dir + "/" + name + ".o";
    writeFile(file, data);
    files += '"';
    for (char c : file) {
      if (c == '"' || c == '\\') files += '\\';
      files += c;
    }
    files += "\"\n";
  };
  auto configure = [&](Module &m) {
    m.setTargetTriple(triple);
    m.setDataLayout(tm->createDataLayout());
  };
  Image ready;
  ready.memory = image.memory;
  ready.guestHash = image.guestHash;
  ready.mapHash = image.mapHash;
  ready.idaddr = image.idaddr;
  ready.id = image.id;
  if (image.memory == MemoryMode::Tlb) {
#ifdef LIFT_TLB_RUNTIME
    StringRef runtime = arm ? StringRef(reinterpret_cast<const char *>(tlb_arm64), sizeof tlb_arm64)
                            : StringRef(reinterpret_cast<const char *>(tlb_x64), sizeof tlb_x64);
    add("tlb_runtime", runtime);
    objectBytes += runtime.size();
#else
    if (options.tlbObj.empty()) fail("--memory tlb requires --tlb-obj PATH");
    auto tlbBuf = readInput(options.tlbObj, 16ull << 20);
    add("tlb_runtime", tlbBuf->getBuffer());
    objectBytes += tlbBuf->getBufferSize();
#endif
  }
  auto appendResp = [&](StringRef file) {
    files += '"';
    for (char c : file) {
      if (c == '"' || c == '\\') files += '\\';
      files += c;
    }
    files += "\"\n";
  };
  size_t completed = 0;
  auto publish = [&] {
    budget.check("table", 8192 + ready.blocks.size());
    Module table("table", ctx);
    configure(table);
    // The loader requires non-overlapping ranges in ascending PC order.
    orderForPublication(ready);
    emitTable(table, ready);
    auto before = files.size();
    auto tableObject = compile(table, *tm);
    add("table", tableObject);
    writeFile(response, files);
    files.resize(before);
    // Reserve 64 MiB plus four times the actual input size for lld.
    budget.check("link", 0, 65536 + (objectBytes + tableObject.size() + 255) / 256);
#ifdef LIFT_PRIVATE_INSTALL
    StringRef linker = privateLinker;
#else
    StringRef linker = LIFT_LD;
#endif
    if (sys::ExecuteAndWait(linker, {linker, "--threads=1", "--pack-dyn-relocs=none",
        "-shared", "-Bsymbolic", "--hash-style=both",
        "-z", "noexecstack", "-z", "norelro", "-z", "max-page-size=65536",
        "--no-undefined", "--build-id=none", "-o", library, "@" + response})) fail("link failed");
    auto linked = readInput(library, image.memory == MemoryMode::Tlb ? (768ull << 20) : (512ull << 20));
    uint64_t unstrippedSize = linked->getBufferSize();
    budget.check("verify", (unstrippedSize + 1023) / 1024);
    verifyLibrary(linked->getBuffer(), arm, ready);
    // Strip non-alloc .symtab/.strtab on TLB libraries after pre-strip check.
    if (image.memory == MemoryMode::Tlb) {
      errs() << "pre_strip_bytes=" << unstrippedSize << "\n";
#ifdef LIFT_TLB_RUNTIME
      budget.check("strip", (unstrippedSize + 1023) / 1024);
      stripRuntime(*linked, library);
      linked.reset();
#else
      linked.reset();
      std::string stripTool;
      if (auto p = sys::findProgramByName("llvm-strip-22")) stripTool = *p;
      else if (auto p = sys::findProgramByName("llvm-strip")) stripTool = *p;
      else if (auto p = sys::findProgramByName("strip")) stripTool = *p;
      if (stripTool.empty()) fail("missing strip tool for TLB library");
      if (sys::ExecuteAndWait(stripTool, {stripTool, "--strip-all", library}))
        fail("strip failed");
#endif
      auto stripped = readInput(library, 512ull << 20);
      errs() << "post_strip_bytes=" << stripped->getBufferSize() << "\n";
      verifyStrippedLibrary(stripped->getBuffer(), arm, ready);
    }
    budget.check("publish");
    std::string path = output;
    if (options.batch) {
      auto n = std::to_string(completed);
      path += "-" + std::string(5 - n.size(), '0') + n + ".so";
    }
    if (chmod(library.c_str(), 0600)) fail("cannot make library private");
    if (options.batch ? rename(library.c_str(), path.c_str()) : link(library.c_str(), path.c_str()))
      fail("cannot publish library");
    progress.published = completed;
    if (options.batch) errs() << "snapshot=" << path << "\n";
  };
  if (image.memory == MemoryMode::Tlb && options.jobs > 1) {
    if (options.batch || options.maxNew)
      fail("--jobs > 1 cannot be combined with --batch or --max-new");
    size_t limit = options.maxFunctions
                       ? std::min<size_t>(options.maxFunctions, image.units.size())
                       : image.units.size();
    struct UnitResult {
      std::vector<uint32_t> resumePcs;
      uint64_t objSize = 0;
      bool hit = false;
    };
    std::vector<UnitResult> results(limit);
    size_t workerCount = std::min<size_t>(options.jobs, std::max<size_t>(1, limit));
    std::vector<std::unique_ptr<TargetMachine>> workerTms;
    workerTms.reserve(workerCount);
    for (size_t w = 0; w < workerCount; ++w) {
      auto wtm = std::unique_ptr<TargetMachine>(backend->createTargetMachine(
          triple, "generic", "", TargetOptions(), Reloc::PIC_));
      if (!wtm) fail("target unavailable");
      workerTms.push_back(std::move(wtm));
    }
    std::atomic<size_t> nextIdx{0};
    std::atomic<bool> failed{false};
    std::mutex initMu, errMu;
    std::exception_ptr firstErr;
    auto worker = [&](size_t wid) {
      try {
        TargetMachine &wtm = *workerTms[wid];
        auto wDataLayout = wtm.createDataLayout();
        std::unique_ptr<LLVMContext> wCtx;
        TlbEmitter wEmit;
        size_t wBatch = 0;
        for (;;) {
          if (failed.load(std::memory_order_relaxed)) break;
          size_t idx = nextIdx.fetch_add(1, std::memory_order_relaxed);
          if (idx >= limit) break;
          const auto &unit = image.units[idx];
          const auto &b = unit.region;
          auto blocks = ArrayRef<Block>(image.blocks).slice(unit.first, unit.count);
          budget.check("cache", 4096 + unit.count, 0, b.pc);
          auto key = keyFor(b, blocks, target, image.memory, arm, image.guestHash);
          auto cpath = cache + "/" + key;
          std::string obj;
          std::vector<uint32_t> resumePcs;
          bool hit = !cache.empty() && lookupTlb(cpath, key, obj, resumePcs);
          if (!hit) {
            budget.check("compile", (wEmit ? 8192 : 65536) + unit.count * 16, 0, b.pc);
            if (!wEmit || wBatch >= 250) {
              wEmit = nullptr;
              wCtx = std::make_unique<LLVMContext>();
              std::lock_guard<std::mutex> lock(initMu);
              wEmit = makeTlbEmitter(*wCtx, fileBytes, execSegs, target, arm);
              wBatch = 0;
            }
            Module m("tlb", *wCtx);
            m.setTargetTriple(triple);
            m.setDataLayout(wDataLayout);
            resumePcs = wEmit(m, unit);
            obj = compile(m, wtm);
            ++wBatch;
            if (!cache.empty()) installTlb(cpath, key, obj, resumePcs);
          }
          writeFile(dir + "/" + std::to_string(b.pc) + ".o", obj);
          results[idx] = {std::move(resumePcs), obj.size(), hit};
        }
      } catch (...) {
        failed.store(true, std::memory_order_relaxed);
        std::lock_guard<std::mutex> lock(errMu);
        if (!firstErr) firstErr = std::current_exception();
      }
    };
    std::vector<std::thread> threads;
    threads.reserve(workerCount);
    for (size_t w = 0; w < workerCount; ++w) threads.emplace_back(worker, w);
    for (auto &t : threads) t.join();
    if (firstErr) std::rethrow_exception(firstErr);
    for (size_t idx = 0; idx < limit; ++idx) {
      const auto &unit = image.units[idx];
      const auto &b = unit.region;
      auto blocks = ArrayRef<Block>(image.blocks).slice(unit.first, unit.count);
      auto &res = results[idx];
      if (res.hit) ++progress.hits;
      else ++progress.built;
      objectBytes += res.objSize;
      appendResp(dir + "/" + std::to_string(b.pc) + ".o");
      size_t added = 0;
      size_t startIdx = ready.blocks.size();
      for (auto &blk : blocks) {
        ready.blocks.push_back(blk);
        ++added;
      }
      for (uint32_t r : res.resumePcs) {
        if (r <= unit.region.pc || r >= unit.region.end) continue;
        ready.blocks.push_back(Block{r, r + 1, unit.region.bytes.take_front(1),
                                     unit.region.weight, true, unit.region.pc});
        ++added;
      }
      ready.units.push_back({unit.region, startIdx, added});
      ++completed;
    }
    publish();
    return;
  }
  Emitter emit;
  std::unique_ptr<LLVMContext> tlbCtx;
  TlbEmitter tlbEmit;
  size_t tlbBatchCount = 0;
  uint64_t next = options.batch;
  for (auto &unit : image.units) {
    if (options.maxFunctions && completed == options.maxFunctions) break;
    auto &b = unit.region;
    auto blocks = ArrayRef<Block>(image.blocks).slice(unit.first, unit.count);
    budget.check("cache", 4096 + unit.count, 0, b.pc);
    auto key = keyFor(b, blocks, target, image.memory, arm, image.guestHash);
    auto path = cache + "/" + key;
    std::string obj;
    std::vector<uint32_t> resumePcs;
    bool hit = false;
    if (!cache.empty()) {
      if (image.memory == MemoryMode::Tlb)
        hit = lookupTlb(path, key, obj, resumePcs);
      else {
        obj = lookup(path, key);
        hit = !obj.empty();
      }
    }
    if (!hit) {
      if (options.maxNew && progress.built == options.maxNew) break;
      budget.check("compile", ((emit || tlbEmit) ? 8192 : 65536) + unit.count * 16, 0, b.pc);
      if (image.memory == MemoryMode::Tlb) {
        // Recreate LLVMContext every 250 functions to keep peak RSS flat.
        if (!tlbEmit || tlbBatchCount >= 250) {
          tlbEmit = nullptr;
          tlbCtx = std::make_unique<LLVMContext>();
          tlbEmit = makeTlbEmitter(*tlbCtx, fileBytes, execSegs, target, arm);
          tlbBatchCount = 0;
        }
        Module m("tlb", *tlbCtx);
        configure(m);
        resumePcs = tlbEmit(m, unit);
        obj = compile(m, *tm);
        ++tlbBatchCount;
        if (!cache.empty()) installTlb(path, key, obj, resumePcs);
      } else {
        if (!emit) emit = registerEmitter(ctx);
        Module m("registers", ctx);
        configure(m);
        emit(m, blocks);
        obj = compile(m, *tm);
        if (!cache.empty()) install(path, key, obj);
      }
      ++progress.built;
    } else {
      ++progress.hits;
    }
    budget.check("bind", 0, 0, b.pc);
    objectBytes += obj.size();
    if (image.memory == MemoryMode::Registers) bindObject(obj, blocks);
    add(std::to_string(b.pc), obj);
    size_t added = 0;
    size_t startIdx = ready.blocks.size();
    for (auto &blk : blocks) {
      ready.blocks.push_back(blk);
      ++added;
    }
    for (uint32_t r : resumePcs) {
      if (r <= unit.region.pc || r >= unit.region.end) continue;
      ready.blocks.push_back(Block{r, r + 1, unit.region.bytes.take_front(1),
                                   unit.region.weight, true, unit.region.pc});
      ++added;
    }
    ready.units.push_back({unit.region, startIdx, added});
    if (++completed == next) {
      publish();
      next *= 2;
    }
  }
  if (progress.published != completed) publish();
}

int main(int argc, char **argv) {
  try {
    bool prefix = argc == 7 && StringRef(argv[5]) == "--verify-prefix";
    bool verifyTlb = argc == 8 && StringRef(argv[5]) == "--verify" &&
                     StringRef(argv[6]) == "--memory" && StringRef(argv[7]) == "tlb";
    bool verify = prefix || verifyTlb || (argc == 6 && StringRef(argv[5]) == "--verify");
    if (argc < 5 || (!verify && argc % 2 == 0))
      fail("usage: lift-tool GUEST MAP TARGET OUTPUT [--memory registers|tlb] [--tlb-obj PATH] [--jobs N] [--memory-mib N] [--cache DIR [--batch N [--max-new N | --max-functions N]]]");
    auto start = std::chrono::steady_clock::now();
    Options options;
#ifdef LIFT_TLB_RUNTIME
    options.memory = MemoryMode::Tlb;
    options.budget.limitKiB = 4096 * 1024;
#endif
    if (verifyTlb) options.memory = MemoryMode::Tlb;
    bool hasLimit = false;
    bool hasJobs = false;
    for (int i = 5; !verify && i < argc; i += 2) {
      StringRef flag(argv[i]);
      if (flag == "--cache" && options.cache.empty() && *argv[i+1])
        options.cache = argv[i+1];
      else if (flag == "--memory" && *argv[i+1]) {
        StringRef mode(argv[i+1]);
        if (mode == "registers") options.memory = MemoryMode::Registers;
        else if (mode == "tlb") options.memory = MemoryMode::Tlb;
        else fail("invalid --memory mode");
      } else if (flag == "--tlb-obj" && options.tlbObj.empty() && *argv[i+1])
        options.tlbObj = argv[i+1];
      else if (flag == "--jobs" && !hasJobs) {
        options.jobs = positiveDecimal(argv[i+1]);
        hasJobs = true;
      } else if (flag == "--batch" && !options.cache.empty() && !options.batch)
        options.batch = positiveDecimal(argv[i+1]);
      else if (flag == "--max-new" && options.batch && !options.maxNew && !options.maxFunctions)
        options.maxNew = positiveDecimal(argv[i+1]);
      else if (flag == "--max-functions" && options.batch && !options.maxNew && !options.maxFunctions)
        options.maxFunctions = positiveDecimal(argv[i+1]);
      else if (flag == "--memory-mib" && !hasLimit) {
        options.budget.limitKiB = uint64_t(positiveDecimal(argv[i+1])) * 1024;
        hasLimit = true;
      } else fail("invalid translation options");
    }
#ifdef LIFT_TLB_RUNTIME
    if (options.memory != MemoryMode::Tlb || !options.tlbObj.empty())
      fail("dedicated TLB builder requires its embedded runtime");
#endif
    options.budget.check("start", 8192);
#ifdef LIFT_PRIVATE_INSTALL
    checkInstall();
#endif
    auto guest = readInput(argv[1], 1ull << 30);
    auto map = readInput(argv[2], 3u << 20);
    options.budget.check("parse", (guest->getBufferSize() + map->getBufferSize() + 1023) / 1024);
    std::vector<std::tuple<uint64_t, uint64_t, uint64_t>> execSegs;
    auto image = parse(guest->getBuffer(), map->getBuffer(), options.budget,
                       options.memory, execSegs);
    if (verify) {
      const auto triple = targetTriple(argv[3]);
      if (prefix) {
        auto n = positiveDecimal(argv[6]);
        if (n > image.units.size()) fail("invalid checkpoint size");
        auto &last = image.units[n - 1];
        image.blocks.resize(last.first + last.count);
        image.units.resize(n);
      }
      orderForPublication(image);
      auto libBytes = readInput(argv[4], 512ull << 20);
      if (options.memory == MemoryMode::Tlb)
        verifyStrippedLibrary(libBytes->getBuffer(), triple.getArch() == Triple::aarch64, image, true);
      else
        verifyLibrary(libBytes->getBuffer(), triple.getArch() == Triple::aarch64, image);
      return 0;
    }
    Progress progress;
    auto report = [&] {
      errs() << "hits=" << progress.hits << " built=" << progress.built
             << " pending=" << image.units.size() - progress.published << "\n";
      auto elapsed = std::chrono::steady_clock::now() - start;
      errs() << "target=" << argv[3] << " guest=" << image.guestHash
             << " translator=" << LIFT_BUILD << " workers=" << options.jobs << " elapsed_ms="
             << std::chrono::duration_cast<std::chrono::milliseconds>(elapsed).count()
             << " self_peak_kib=" << peakKiB(RUSAGE_SELF)
             << " linker_peak_kib=" << peakKiB(RUSAGE_CHILDREN) << "\n";
    };
    try {
      translate(image, argv[3], argv[4], options, progress, guest->getBuffer(), execSegs);
    } catch (...) {
      report();
      throw;
    }
    report();
    return 0;
  } catch (const std::exception &e) {
    errs() << "lift-tool: " << e.what() << "\n";
    return 1;
  }
}
