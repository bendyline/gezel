/*
 * gezel-sandbox — start a command under rules it cannot lift.
 *
 *   gezel-sandbox [rules] -- <command> [args...]
 *   gezel-sandbox --features
 *   gezel-sandbox --self-test
 *   gezel-sandbox --help
 *
 * Rules:
 *   --deny-net          sockets of the AF_UNIX family only (see below)
 *   --deny-sockets      no sockets at all; socketpair(AF_UNIX) still works
 *   --deny-processes    threads, but no new process
 *   --deny-signals      signals reach only the command's own processes;
 *                       this process only, where Landlock cannot scope them
 *   --read <path>       Landlock: read files and list folders below path
 *   --exec <path>       Landlock: read and execute below path
 *   --write <path>      Landlock: read, write, create and remove below path
 *   --cpu-seconds <n>   RLIMIT_CPU: SIGXCPU at n seconds, SIGKILL one later
 *   --file-bytes <n>    RLIMIT_FSIZE
 *   --reap              start the command as a child, and end everything it
 *                       leaves behind when it ends
 *
 * Each rule is a flag, and a run must name at least one: the runner says
 * what it wants, so a rule added later never changes what an existing caller
 * gets. An unknown flag is refused, so a newer runner asking an older helper
 * for a rule it lacks fails loudly instead of running unconfined. --features
 * lists the rules this build has, one per line; whether this kernel enforces
 * them is for the caller to prove, as the sandbox runners do.
 *
 * Every rule is one an unprivileged process can apply to itself before it
 * execs, because that is what works under Docker's default seccomp profile
 * (creating namespaces does not). no_new_privs is set first, for all of them.
 * Seccomp rules are separate filters; the kernel applies the strictest answer.
 *
 * --deny-net gives a script the property systemd's
 * RestrictAddressFamilies=AF_UNIX gives it, where systemd is not there to
 * ask: inside a container, on WSL, on a server without a user session. Its
 * seccomp filter:
 *   - kills any syscall made under a foreign ABI (i386 or x32 on x86-64),
 *     which would otherwise reach a socketcall() the filter never sees;
 *   - lets socket() and socketpair() create AF_UNIX sockets only, and answers
 *     every other family with EAFNOSUPPORT, as RestrictAddressFamilies does;
 *   - refuses io_uring, whose socket operations bypass the socket() check,
 *     and ptrace / process_vm_* / pidfd_getfd, which would let the script
 *     reach into a process outside the filter. pidfd_getfd would copy an
 *     open socket out of the parent, which is the Gezel daemon.
 *
 * --deny-sockets is the same with no family allowed at all, for programs that
 * only read and write files: an AF_UNIX socket could reach the person's D-Bus,
 * which can ask systemd to start a program outside the sandbox (ADR 0048).
 *
 * The Landlock rules handle every right this kernel knows, so whatever is not
 * granted is refused, TCP included where the kernel can filter it. Where the
 * kernel can scope them (Landlock ABI 6), abstract Unix sockets and, with
 * --deny-signals, signals stay inside the sandbox too.
 *
 * Inherited file descriptors are left alone: the sandbox runner passes the
 * command exactly the pipes it needs.
 *
 * Exit codes: 64 for a usage error, 126 when a rule could not be applied,
 * 127 when the command could not be started. With --reap, the command's own
 * exit code, or 128 plus the signal that ended it.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <linux/types.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

#if defined(__x86_64__)
#define SANDBOX_AUDIT_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define SANDBOX_AUDIT_ARCH AUDIT_ARCH_AARCH64
#else
#error "gezel-sandbox supports x86-64 and arm64 only"
#endif

#ifndef SECCOMP_RET_KILL_PROCESS
#define SECCOMP_RET_KILL_PROCESS SECCOMP_RET_KILL
#endif

#define X32_SYSCALL_BIT 0x40000000u

/* Syscalls since 5.1 share one number on every architecture. */
#ifndef __NR_pidfd_send_signal
#define __NR_pidfd_send_signal 424
#endif
#ifndef __NR_clone3
#define __NR_clone3 435
#endif
#ifndef __NR_pidfd_getfd
#define __NR_pidfd_getfd 438
#endif
#ifndef __NR_landlock_create_ruleset
#define __NR_landlock_create_ruleset 444
#endif
#ifndef __NR_landlock_add_rule
#define __NR_landlock_add_rule 445
#endif
#ifndef __NR_landlock_restrict_self
#define __NR_landlock_restrict_self 446
#endif

/*
 * Landlock's interface, spelled out so that the build does not depend on how
 * new the kernel headers are. The values are part of the kernel's ABI.
 */
#define LL_CREATE_RULESET_VERSION (1U << 0)
#define LL_RULE_PATH_BENEATH 1
#define LL_FS_EXECUTE (1ULL << 0)
#define LL_FS_WRITE_FILE (1ULL << 1)
#define LL_FS_READ_FILE (1ULL << 2)
#define LL_FS_READ_DIR (1ULL << 3)
#define LL_FS_REMOVE_DIR (1ULL << 4)
#define LL_FS_REMOVE_FILE (1ULL << 5)
#define LL_FS_MAKE_CHAR (1ULL << 6)
#define LL_FS_MAKE_DIR (1ULL << 7)
#define LL_FS_MAKE_REG (1ULL << 8)
#define LL_FS_MAKE_SOCK (1ULL << 9)
#define LL_FS_MAKE_FIFO (1ULL << 10)
#define LL_FS_MAKE_BLOCK (1ULL << 11)
#define LL_FS_MAKE_SYM (1ULL << 12)
#define LL_FS_REFER (1ULL << 13)    /* ABI 2 */
#define LL_FS_TRUNCATE (1ULL << 14) /* ABI 3 */
#define LL_FS_IOCTL_DEV (1ULL << 15) /* ABI 5 */
#define LL_NET_BIND_TCP (1ULL << 0)  /* ABI 4 */
#define LL_NET_CONNECT_TCP (1ULL << 1)
#define LL_SCOPE_ABSTRACT_UNIX_SOCKET (1ULL << 0) /* ABI 6 */
#define LL_SCOPE_SIGNAL (1ULL << 1)

struct ll_ruleset_attr {
  __u64 handled_access_fs;
  __u64 handled_access_net;
  __u64 scoped;
};

struct ll_path_beneath_attr {
  __u64 allowed_access;
  __s32 parent_fd;
} __attribute__((packed));

#define LL_FILE_RIGHTS (LL_FS_EXECUTE | LL_FS_WRITE_FILE | LL_FS_READ_FILE | LL_FS_TRUNCATE | LL_FS_IOCTL_DEV)
#define LL_READ (LL_FS_READ_FILE | LL_FS_READ_DIR)
#define LL_EXEC (LL_READ | LL_FS_EXECUTE)
#define LL_WRITE                                                                         \
  (LL_READ | LL_FS_WRITE_FILE | LL_FS_REMOVE_DIR | LL_FS_REMOVE_FILE | LL_FS_MAKE_DIR | \
   LL_FS_MAKE_REG | LL_FS_MAKE_SYM | LL_FS_REFER | LL_FS_TRUNCATE)

/* The rules this build has, as --features prints them. */
static const char *const FEATURES[] = {
    "deny-net", "deny-sockets", "deny-processes", "deny-signals", "landlock", "limits", "reap",
};

#define RET(value) BPF_STMT(BPF_RET | BPF_K, (value))
#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, (field))
/* args[0] low word: both supported targets are little-endian. */
#define ARG0 ((unsigned int)offsetof(struct seccomp_data, args[0]))

/* Every filter starts here: a foreign ABI could reach syscalls it never sees. */
#if defined(__x86_64__)
#define ABI_CHECK                                                    \
  LOAD((unsigned int)offsetof(struct seccomp_data, arch)),           \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SANDBOX_AUDIT_ARCH, 1, 0), \
      RET(SECCOMP_RET_KILL_PROCESS),                                 \
      LOAD((unsigned int)offsetof(struct seccomp_data, nr)),         \
      BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, X32_SYSCALL_BIT, 0, 1),    \
      RET(SECCOMP_RET_KILL_PROCESS)
#else
#define ABI_CHECK                                                    \
  LOAD((unsigned int)offsetof(struct seccomp_data, arch)),           \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SANDBOX_AUDIT_ARCH, 1, 0), \
      RET(SECCOMP_RET_KILL_PROCESS),                                 \
      LOAD((unsigned int)offsetof(struct seccomp_data, nr))
#endif

/* socket()/socketpair(): AF_UNIX passes, every other family is refused. */
#define FAMILY_CHECK(nr)                                              \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (nr), 0, 4), LOAD(ARG0),        \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_UNIX, 0, 1),             \
      RET(SECCOMP_RET_ALLOW), RET(SECCOMP_RET_ERRNO | EAFNOSUPPORT)

#define ANSWER(nr, value) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (nr), 0, 1), RET(value)
#define REFUSE(nr) ANSWER((nr), SECCOMP_RET_ERRNO | EPERM)

/* Ways out of a socket filter: another process's memory, its sockets, io_uring. */
#define REFUSE_REACH                                                                       \
  REFUSE(__NR_io_uring_setup), REFUSE(__NR_io_uring_enter), REFUSE(__NR_io_uring_register), \
      REFUSE(__NR_ptrace), REFUSE(__NR_process_vm_readv), REFUSE(__NR_process_vm_writev),   \
      REFUSE(__NR_pidfd_getfd)

static struct sock_filter deny_net_filter[] = {
    ABI_CHECK,
    FAMILY_CHECK(__NR_socket),
    FAMILY_CHECK(__NR_socketpair),
    REFUSE_REACH,
    RET(SECCOMP_RET_ALLOW),
};

static struct sock_filter deny_sockets_filter[] = {
    ABI_CHECK,
    ANSWER(__NR_socket, SECCOMP_RET_ERRNO | EAFNOSUPPORT),
    FAMILY_CHECK(__NR_socketpair),
    REFUSE_REACH,
    RET(SECCOMP_RET_ALLOW),
};

/*
 * A thread is a clone() with CLONE_THREAD. clone3() passes its flags in
 * memory a filter cannot read, so it answers ENOSYS, and the C library falls
 * back to clone().
 */
static struct sock_filter deny_processes_filter[] = {
    ABI_CHECK,
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_clone, 0, 3),
    LOAD(ARG0),
    BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, CLONE_THREAD, 1, 0),
    RET(SECCOMP_RET_ERRNO | EPERM),
    /* Reached by clone with CLONE_THREAD only, after the LOAD above. */
    LOAD((unsigned int)offsetof(struct seccomp_data, nr)),
    ANSWER(__NR_clone3, SECCOMP_RET_ERRNO | ENOSYS),
#ifdef __NR_fork
    REFUSE(__NR_fork),
#endif
#ifdef __NR_vfork
    REFUSE(__NR_vfork),
#endif
    RET(SECCOMP_RET_ALLOW),
};

/* A signal by pid passes when it is this process's own pid. */
#define OWN_PID_ONLY(call, self)                                     \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (call), 0, 5), LOAD(ARG0),     \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (self), 0, 1),             \
      RET(SECCOMP_RET_ALLOW), RET(SECCOMP_RET_ERRNO | EPERM),        \
      LOAD((unsigned int)offsetof(struct seccomp_data, nr))

#define MAX_PATHS 256

struct rules {
  int deny_net, deny_sockets, deny_processes, deny_signals, reap;
  int limits;
  const char *read[MAX_PATHS], *exec[MAX_PATHS], *write[MAX_PATHS];
  size_t nread, nexec, nwrite;
  rlim_t cpu_seconds, file_bytes;
  int has_cpu, has_file;
};

static void print_usage(FILE *stream) {
  fprintf(stream,
          "usage: gezel-sandbox [rules] -- <command> [args...]\n"
          "       gezel-sandbox --features\n"
          "       gezel-sandbox --self-test\n"
          "       gezel-sandbox --help\n"
          "rules: --deny-net --deny-sockets --deny-processes --deny-signals\n"
          "       --read <path> --exec <path> --write <path>\n"
          "       --cpu-seconds <n> --file-bytes <n> --reap\n");
}

static int usage(void) {
  print_usage(stderr);
  return 64;
}

static int set_no_new_privs(void) {
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) {
    fprintf(stderr, "gezel-sandbox: PR_SET_NO_NEW_PRIVS failed: %s\n", strerror(errno));
    return -1;
  }
  return 0;
}

static int install_filter(const char *rule, struct sock_filter *filter, size_t length) {
  struct sock_fprog program = {.len = (unsigned short)length, .filter = filter};
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program, 0, 0) != 0) {
    fprintf(stderr, "gezel-sandbox: %s: installing the seccomp filter failed: %s\n", rule,
            strerror(errno));
    return -1;
  }
  return 0;
}

#define INSTALL(rule, filter) install_filter((rule), (filter), sizeof(filter) / sizeof((filter)[0]))

static int apply_deny_net(void) { return INSTALL("--deny-net", deny_net_filter); }
static int apply_deny_sockets(void) { return INSTALL("--deny-sockets", deny_sockets_filter); }
static int apply_deny_processes(void) { return INSTALL("--deny-processes", deny_processes_filter); }

static int apply_deny_signals(void) {
  __u32 self = (__u32)getpid();
  struct sock_filter filter[] = {
      ABI_CHECK,
      OWN_PID_ONLY(__NR_kill, self),
      OWN_PID_ONLY(__NR_tgkill, self),
      OWN_PID_ONLY(__NR_rt_sigqueueinfo, self),
      OWN_PID_ONLY(__NR_rt_tgsigqueueinfo, self),
      /* A thread id or a pidfd cannot be checked against this process. */
      REFUSE(__NR_tkill),
      REFUSE(__NR_pidfd_send_signal),
      RET(SECCOMP_RET_ALLOW),
  };
  return INSTALL("--deny-signals", filter);
}

/* Set once Landlock confines this process's signals to its own domain (ABI 6). */
static int signals_scoped;

static long landlock_abi(void) {
  return syscall(__NR_landlock_create_ruleset, NULL, 0, LL_CREATE_RULESET_VERSION);
}

static int add_path(int ruleset, const char *path, __u64 rights, __u64 handled) {
  int fd = open(path, O_PATH | O_CLOEXEC);
  if (fd < 0) {
    fprintf(stderr, "gezel-sandbox: landlock: cannot open %s: %s\n", path, strerror(errno));
    return -1;
  }
  struct stat info;
  if (fstat(fd, &info) != 0) {
    fprintf(stderr, "gezel-sandbox: landlock: cannot stat %s: %s\n", path, strerror(errno));
    close(fd);
    return -1;
  }
  __u64 allowed = rights & handled;
  /* A file takes only the rights that apply to files. */
  if (!S_ISDIR(info.st_mode)) allowed &= LL_FILE_RIGHTS;
  struct ll_path_beneath_attr rule = {.allowed_access = allowed, .parent_fd = fd};
  long added = syscall(__NR_landlock_add_rule, ruleset, LL_RULE_PATH_BENEATH, &rule, 0);
  int error = errno;
  close(fd);
  if (added != 0) {
    fprintf(stderr, "gezel-sandbox: landlock: cannot add %s: %s\n", path, strerror(error));
    return -1;
  }
  return 0;
}

static int apply_landlock(const struct rules *rules) {
  long abi = landlock_abi();
  if (abi < 1) {
    fprintf(stderr, "gezel-sandbox: landlock: not available on this kernel: %s\n",
            strerror(errno));
    return -1;
  }
  /* Before ABI 3, open(O_RDONLY | O_TRUNC) empties a file that may only be read. */
  if (abi < 3) {
    fprintf(stderr,
            "gezel-sandbox: landlock: ABI %ld cannot refuse truncation; Linux 6.2 or later is "
            "needed\n",
            abi);
    return -1;
  }
  __u64 handled = LL_FS_EXECUTE | LL_FS_WRITE_FILE | LL_FS_READ_FILE | LL_FS_READ_DIR |
                  LL_FS_REMOVE_DIR | LL_FS_REMOVE_FILE | LL_FS_MAKE_CHAR | LL_FS_MAKE_DIR |
                  LL_FS_MAKE_REG | LL_FS_MAKE_SOCK | LL_FS_MAKE_FIFO | LL_FS_MAKE_BLOCK |
                  LL_FS_MAKE_SYM | LL_FS_REFER | LL_FS_TRUNCATE;
  if (abi >= 5) handled |= LL_FS_IOCTL_DEV;
  struct ll_ruleset_attr attr = {.handled_access_fs = handled};
  if (abi >= 4) attr.handled_access_net = LL_NET_BIND_TCP | LL_NET_CONNECT_TCP;
  if (abi >= 6) {
    attr.scoped = LL_SCOPE_ABSTRACT_UNIX_SOCKET;
    if (rules->deny_signals) attr.scoped |= LL_SCOPE_SIGNAL;
  }
  int ruleset = (int)syscall(__NR_landlock_create_ruleset, &attr, sizeof(attr), 0);
  if (ruleset < 0) {
    fprintf(stderr, "gezel-sandbox: landlock: cannot create a ruleset: %s\n", strerror(errno));
    return -1;
  }
  int failed = 0;
  for (size_t i = 0; i < rules->nread && !failed; i++)
    failed = add_path(ruleset, rules->read[i], LL_READ, handled);
  for (size_t i = 0; i < rules->nexec && !failed; i++)
    failed = add_path(ruleset, rules->exec[i], LL_EXEC, handled);
  for (size_t i = 0; i < rules->nwrite && !failed; i++)
    failed = add_path(ruleset, rules->write[i], LL_WRITE, handled);
  if (!failed && syscall(__NR_landlock_restrict_self, ruleset, 0) != 0) {
    fprintf(stderr, "gezel-sandbox: landlock: cannot restrict this process: %s\n",
            strerror(errno));
    failed = 1;
  }
  if (!failed && (attr.scoped & LL_SCOPE_SIGNAL)) signals_scoped = 1;
  close(ruleset);
  return failed ? -1 : 0;
}

static int set_limit(int resource, rlim_t soft, rlim_t hard, const char *rule) {
  struct rlimit limit = {.rlim_cur = soft, .rlim_max = hard};
  if (setrlimit(resource, &limit) != 0) {
    fprintf(stderr, "gezel-sandbox: %s: setrlimit failed: %s\n", rule, strerror(errno));
    return -1;
  }
  return 0;
}

/* The kernel checks the hard CPU limit first and answers it with SIGKILL, so
 * equal limits would never send the SIGXCPU that tells a caller why the command
 * ended. The hard limit sits a second above, where the inherited one has room,
 * and ends a command that ignores SIGXCPU. */
static int set_cpu_limit(rlim_t seconds, const char *rule) {
  struct rlimit inherited;
  if (getrlimit(RLIMIT_CPU, &inherited) != 0) {
    fprintf(stderr, "gezel-sandbox: %s: getrlimit failed: %s\n", rule, strerror(errno));
    return -1;
  }
  rlim_t hard = seconds < inherited.rlim_max ? seconds + 1 : seconds;
  return set_limit(RLIMIT_CPU, seconds, hard, rule);
}

/* Everything the command is started under, in the order that lets each apply. */
static int apply_rules(const struct rules *rules) {
  if (set_no_new_privs() != 0) return -1;
  if (rules->has_cpu && set_cpu_limit(rules->cpu_seconds, "--cpu-seconds") != 0) return -1;
  if (rules->has_file &&
      set_limit(RLIMIT_FSIZE, rules->file_bytes, rules->file_bytes, "--file-bytes") != 0)
    return -1;
  if ((rules->nread || rules->nexec || rules->nwrite) && apply_landlock(rules) != 0) return -1;
  if (rules->deny_net && apply_deny_net() != 0) return -1;
  if (rules->deny_sockets && apply_deny_sockets() != 0) return -1;
  /* Landlock's scope lets the command's processes signal one another and
   * nothing else. Without it, a filter lets each signal itself alone. */
  if (rules->deny_signals && !signals_scoped && apply_deny_signals() != 0) return -1;
  if (rules->deny_processes && apply_deny_processes() != 0) return -1;
  return 0;
}

/* Kill every child of this process, again and again, until none is left. */
static void end_children(void) {
  for (;;) {
    pid_t self = getpid();
    DIR *proc = opendir("/proc");
    if (proc) {
      struct dirent *entry;
      while ((entry = readdir(proc)) != NULL) {
        char *end;
        long pid = strtol(entry->d_name, &end, 10);
        if (*end != '\0' || pid <= 0) continue;
        char path[64];
        snprintf(path, sizeof(path), "/proc/%ld/stat", pid);
        FILE *stat = fopen(path, "r");
        if (!stat) continue;
        char line[512];
        size_t length = fread(line, 1, sizeof(line) - 1, stat);
        fclose(stat);
        line[length] = '\0';
        /* "pid (comm) state ppid": comm may hold spaces and parentheses. */
        char *close_paren = strrchr(line, ')');
        long ppid = 0;
        if (close_paren && sscanf(close_paren + 1, " %*c %ld", &ppid) == 1 && ppid == self)
          kill((pid_t)pid, SIGKILL);
      }
      closedir(proc);
    }
    /* Not a blocking wait: a process handed to us after the scan would hold
     * it until it ended by itself. Look again instead. */
    int status;
    pid_t reaped = waitpid(-1, &status, WNOHANG);
    if (reaped < 0 && errno == ECHILD) return;
    if (reaped == 0) usleep(10 * 1000);
  }
}

/*
 * Start the command as a child and wait. As the subreaper, this process
 * inherits whatever the command leaves behind, and ends it. If this process
 * dies, the command is sent SIGKILL.
 */
static int run_reaped(const struct rules *rules, char **command) {
  if (prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0) {
    fprintf(stderr, "gezel-sandbox: --reap: PR_SET_CHILD_SUBREAPER failed: %s\n",
            strerror(errno));
    return 126;
  }
  pid_t parent = getpid();
  pid_t child = fork();
  if (child < 0) {
    fprintf(stderr, "gezel-sandbox: --reap: fork failed: %s\n", strerror(errno));
    return 126;
  }
  if (child == 0) {
    if (prctl(PR_SET_PDEATHSIG, SIGKILL, 0, 0, 0) != 0 || getppid() != parent) _exit(126);
    if (apply_rules(rules) != 0) _exit(126);
    execvp(command[0], command);
    fprintf(stderr, "gezel-sandbox: could not run %s: %s\n", command[0], strerror(errno));
    _exit(127);
  }
  int status = 0;
  for (;;) {
    pid_t reaped = waitpid(-1, &status, 0);
    if (reaped == child) break;
    if (reaped < 0 && errno != EINTR) {
      fprintf(stderr, "gezel-sandbox: --reap: waiting failed: %s\n", strerror(errno));
      status = 126 << 8;
      break;
    }
  }
  end_children();
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
  return 126;
}

static int print_features(void) {
  for (size_t i = 0; i < sizeof(FEATURES) / sizeof(FEATURES[0]); i++) puts(FEATURES[i]);
  return 0;
}

/* ---- self-test: every rule, checked from inside it ---- */

static int fail(const char *rule, const char *what) {
  fprintf(stderr, "gezel-sandbox: %s: %s\n", rule, what);
  return 1;
}

static int refused_syscalls(const char *rule) {
  static const struct {
    long nr;
    const char *name;
  } REFUSED[] = {
      {__NR_io_uring_setup, "io_uring_setup"},       {__NR_io_uring_enter, "io_uring_enter"},
      {__NR_io_uring_register, "io_uring_register"}, {__NR_ptrace, "ptrace"},
      {__NR_process_vm_readv, "process_vm_readv"},   {__NR_process_vm_writev, "process_vm_writev"},
      {__NR_pidfd_getfd, "pidfd_getfd"},
  };
  /* Each is called with arguments that would fail some other way, or do
   * nothing, if it got through, so EPERM means a filter refused it. */
  for (size_t i = 0; i < sizeof(REFUSED) / sizeof(REFUSED[0]); i++) {
    errno = 0;
    if (syscall(REFUSED[i].nr, -1L, 0L, 0L, 0L, 0L, 0L) != -1 || errno != EPERM) {
      fprintf(stderr, "gezel-sandbox: %s: %s was not refused\n", rule, REFUSED[i].name);
      return 1;
    }
  }
  return 0;
}

static int test_deny_net(void) {
  if (set_no_new_privs() != 0 || apply_deny_net() != 0) return 2;
  if (socket(AF_INET, SOCK_STREAM, 0) >= 0 || errno != EAFNOSUPPORT)
    return fail("--deny-net", "an AF_INET socket was not refused");
  if (socket(AF_INET6, SOCK_DGRAM, 0) >= 0)
    return fail("--deny-net", "an AF_INET6 socket was not refused");
  int local = socket(AF_UNIX, SOCK_STREAM, 0);
  if (local < 0) return fail("--deny-net", "an AF_UNIX socket was refused");
  close(local);
  int pair[2];
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0)
    return fail("--deny-net", "an AF_UNIX socketpair was refused");
  return refused_syscalls("--deny-net");
}

static int test_deny_sockets(void) {
  if (set_no_new_privs() != 0 || apply_deny_sockets() != 0) return 2;
  if (socket(AF_UNIX, SOCK_STREAM, 0) >= 0 || errno != EAFNOSUPPORT)
    return fail("--deny-sockets", "an AF_UNIX socket was not refused");
  if (socket(AF_INET, SOCK_STREAM, 0) >= 0)
    return fail("--deny-sockets", "an AF_INET socket was not refused");
  int pair[2];
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0)
    return fail("--deny-sockets", "an AF_UNIX socketpair was refused");
  if (socketpair(AF_INET, SOCK_STREAM, 0, pair) == 0)
    return fail("--deny-sockets", "an AF_INET socketpair was not refused");
  return refused_syscalls("--deny-sockets");
}

static void *thread_body(void *arg) { return arg; }

static int test_deny_processes(void) {
  if (set_no_new_privs() != 0 || apply_deny_processes() != 0) return 2;
  pthread_t thread;
  if (pthread_create(&thread, NULL, thread_body, NULL) != 0)
    return fail("--deny-processes", "a thread could not start");
  pthread_join(thread, NULL);
  pid_t child = fork();
  if (child == 0) _exit(0);
  if (child > 0) {
    waitpid(child, NULL, 0);
    return fail("--deny-processes", "fork was not refused");
  }
  return 0;
}

static int test_deny_signals(void) {
  if (set_no_new_privs() != 0 || apply_deny_signals() != 0) return 2;
  if (kill(getpid(), 0) != 0) return fail("--deny-signals", "a signal to itself was refused");
  if (raise(0) != 0) return fail("--deny-signals", "raise was refused");
  if (kill(getppid(), 0) == 0 || errno != EPERM)
    return fail("--deny-signals", "a signal to the parent was not refused");
  if (kill(0, 0) == 0) return fail("--deny-signals", "a signal to the group was not refused");
  if (kill(-1, 0) == 0) return fail("--deny-signals", "a signal to everyone was not refused");
  return 0;
}

/* Where Landlock scopes signals, a process can signal its own child, and not its parent. */
static int test_signal_scope(void) {
  if (landlock_abi() < 6) return 0; /* The filter above is the rule then. */
  struct rules rules = {.deny_signals = 1};
  if (set_no_new_privs() != 0 || apply_landlock(&rules) != 0) return 2;
  if (!signals_scoped) return fail("--deny-signals", "Landlock did not scope signals");
  if (kill(getpid(), 0) != 0) return fail("--deny-signals", "a signal to itself was refused");
  if (kill(getppid(), 0) == 0 || errno != EPERM)
    return fail("--deny-signals", "a signal to the parent was not refused");
  pid_t child = fork();
  if (child == 0) {
    alarm(5); /* Ends it, should the signal below not arrive. */
    pause();
    _exit(0);
  }
  if (child < 0) return fail("--deny-signals", "fork failed");
  int sent = kill(child, SIGKILL);
  waitpid(child, NULL, 0);
  if (sent != 0) return fail("--deny-signals", "a signal to its own child was refused");
  return 0;
}

static int test_landlock(void) {
  char root[] = "/tmp/gezel-sandbox-self-test-XXXXXX";
  if (!mkdtemp(root)) return fail("landlock", "cannot make a folder to test in");
  char shown[64], hidden[64], written[64], planted[96], secret[96], kept[96];
  snprintf(shown, sizeof(shown), "%s/shown", root);
  snprintf(hidden, sizeof(hidden), "%s/hidden", root);
  snprintf(written, sizeof(written), "%s/write", root);
  snprintf(planted, sizeof(planted), "%s/planted", shown);
  snprintf(secret, sizeof(secret), "%s/secret", hidden);
  snprintf(kept, sizeof(kept), "%s/kept", shown);
  if (mkdir(shown, 0700) || mkdir(hidden, 0700) || mkdir(written, 0700))
    return fail("landlock", "cannot make folders to test in");
  int fd = open(secret, O_CREAT | O_WRONLY, 0600);
  if (fd < 0) return fail("landlock", "cannot make a file to test with");
  close(fd);
  fd = open(kept, O_CREAT | O_WRONLY, 0600);
  if (fd < 0 || write(fd, "kept", 4) != 4) return fail("landlock", "cannot make a file to test with");
  close(fd);

  pid_t child = fork();
  if (child == 0) {
    struct rules rules = {.nread = 1, .nwrite = 1};
    rules.read[0] = shown;
    rules.write[0] = written;
    if (set_no_new_privs() != 0 || apply_landlock(&rules) != 0) _exit(2);
    if (open(secret, O_RDONLY) >= 0) _exit(fail("landlock", "a hidden file could be read"));
    if (open(planted, O_CREAT | O_WRONLY, 0600) >= 0)
      _exit(fail("landlock", "a read folder could be written to"));
    if (opendir(shown) == NULL) _exit(fail("landlock", "a read folder could not be listed"));
    int truncated = open(kept, O_RDONLY | O_TRUNC);
    if (truncated >= 0) close(truncated);
    struct stat info;
    if (stat(kept, &info) != 0 || info.st_size != 4)
      _exit(fail("landlock", "a file that may only be read was emptied"));
    char made[96];
    snprintf(made, sizeof(made), "%s/made", written);
    int out = open(made, O_CREAT | O_WRONLY, 0600);
    if (out < 0) _exit(fail("landlock", "the write folder could not be written to"));
    close(out);
    if (unlink(made) != 0) _exit(fail("landlock", "a file in the write folder could not be removed"));
    _exit(0);
  }
  int status = 1;
  if (child > 0) waitpid(child, &status, 0);
  unlink(secret);
  unlink(planted);
  unlink(kept);
  rmdir(shown);
  rmdir(hidden);
  rmdir(written);
  rmdir(root);
  return child > 0 && WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}

static int test_limits(void) {
  struct rules rules = {.has_cpu = 1, .cpu_seconds = 30, .has_file = 1, .file_bytes = 4096};
  if (apply_rules(&rules) != 0) return 2;
  struct rlimit limit;
  if (getrlimit(RLIMIT_CPU, &limit) != 0 || limit.rlim_cur != 30)
    return fail("--cpu-seconds", "the limit did not hold");
  if (getrlimit(RLIMIT_FSIZE, &limit) != 0 || limit.rlim_cur != 4096)
    return fail("--file-bytes", "the limit did not hold");
  return 0;
}

/* Each rule is tested in a child of its own, so that one rule cannot hide another. */
static int self_test(void) {
  static const struct {
    const char *name;
    int (*test)(void);
  } TESTS[] = {
      {"--deny-net", test_deny_net},
      {"--deny-sockets", test_deny_sockets},
      {"--deny-processes", test_deny_processes},
      {"--deny-signals", test_deny_signals},
      {"--deny-signals (Landlock)", test_signal_scope},
      {"landlock", test_landlock},
      {"limits", test_limits},
  };
  int failed = 0;
  for (size_t i = 0; i < sizeof(TESTS) / sizeof(TESTS[0]); i++) {
    fflush(NULL);
    pid_t child = fork();
    if (child < 0) return fail("self-test", "fork failed");
    if (child == 0) _exit(TESTS[i].test());
    int status;
    waitpid(child, &status, 0);
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
      fprintf(stderr, "gezel-sandbox: self-test of %s failed\n", TESTS[i].name);
      failed = 1;
    }
  }
  if (failed) return 1;
  puts("gezel-sandbox: ok");
  return 0;
}

/* ---- arguments ---- */

static int parse_count(const char *flag, const char *text, rlim_t *out) {
  char *end;
  errno = 0;
  unsigned long long value = strtoull(text, &end, 10);
  if (errno != 0 || *end != '\0' || text[0] == '\0' || text[0] == '-' || value == 0) {
    fprintf(stderr, "gezel-sandbox: %s needs a positive whole number, not %s\n", flag, text);
    return -1;
  }
  *out = (rlim_t)value;
  return 0;
}

static int add_rule_path(const char *flag, const char *path, const char **list, size_t *count) {
  if (*count >= MAX_PATHS) {
    fprintf(stderr, "gezel-sandbox: at most %d paths for %s\n", MAX_PATHS, flag);
    return -1;
  }
  if (path[0] != '/') {
    fprintf(stderr, "gezel-sandbox: %s needs an absolute path, not %s\n", flag, path);
    return -1;
  }
  list[(*count)++] = path;
  return 0;
}

int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "--features") == 0) return print_features();
  if (argc == 2 && strcmp(argv[1], "--self-test") == 0) return self_test();
  if (argc == 2 && strcmp(argv[1], "--help") == 0) {
    print_usage(stdout);
    return 0;
  }

  static struct rules rules;
  int count = 0;
  int i = 1;
  for (; i < argc && strcmp(argv[i], "--") != 0; i++) {
    const char *flag = argv[i];
    const char *value = i + 1 < argc ? argv[i + 1] : NULL;
    int takes_value = 1;
    if (strcmp(flag, "--deny-net") == 0) {
      rules.deny_net = 1;
      takes_value = 0;
    } else if (strcmp(flag, "--deny-sockets") == 0) {
      rules.deny_sockets = 1;
      takes_value = 0;
    } else if (strcmp(flag, "--deny-processes") == 0) {
      rules.deny_processes = 1;
      takes_value = 0;
    } else if (strcmp(flag, "--deny-signals") == 0) {
      rules.deny_signals = 1;
      takes_value = 0;
    } else if (strcmp(flag, "--reap") == 0) {
      rules.reap = 1;
      takes_value = 0;
    } else if (value == NULL || strcmp(value, "--") == 0) {
      if (strcmp(flag, "--read") && strcmp(flag, "--exec") && strcmp(flag, "--write") &&
          strcmp(flag, "--cpu-seconds") && strcmp(flag, "--file-bytes")) {
        fprintf(stderr,
                "gezel-sandbox: unknown option %s; --features lists the rules this build has\n",
                flag);
        return usage();
      }
      fprintf(stderr, "gezel-sandbox: %s needs a value\n", flag);
      return usage();
    } else if (strcmp(flag, "--read") == 0) {
      if (add_rule_path(flag, value, rules.read, &rules.nread) != 0) return usage();
    } else if (strcmp(flag, "--exec") == 0) {
      if (add_rule_path(flag, value, rules.exec, &rules.nexec) != 0) return usage();
    } else if (strcmp(flag, "--write") == 0) {
      if (add_rule_path(flag, value, rules.write, &rules.nwrite) != 0) return usage();
    } else if (strcmp(flag, "--cpu-seconds") == 0) {
      if (parse_count(flag, value, &rules.cpu_seconds) != 0) return usage();
      rules.has_cpu = 1;
    } else if (strcmp(flag, "--file-bytes") == 0) {
      if (parse_count(flag, value, &rules.file_bytes) != 0) return usage();
      rules.has_file = 1;
    } else {
      fprintf(stderr, "gezel-sandbox: unknown option %s; --features lists the rules this build has\n",
              flag);
      return usage();
    }
    count++;
    if (takes_value) i++;
  }
  if (i + 1 >= argc) return usage();
  if (count == 0) {
    fprintf(stderr, "gezel-sandbox: name at least one rule; --features lists them\n");
    return usage();
  }

  char **command = &argv[i + 1];
  if (rules.reap) return run_reaped(&rules, command);
  if (apply_rules(&rules) != 0) return 126;
  execvp(command[0], command);
  fprintf(stderr, "gezel-sandbox: could not run %s: %s\n", command[0], strerror(errno));
  return 127;
}
