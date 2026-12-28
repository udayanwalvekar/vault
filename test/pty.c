// A terminal for the tests: runs a command inside a pseudo-terminal of a given size, so the command sees a real
// terminal (colours, a window width, Ctrl-C). What arrives on this program's input is typed into that terminal; what
// the command draws comes out on this program's output, byte for byte. It ends with the command's own exit code.
//   pty <columns> <rows> <command> [arguments...]
// Built by test/screen.mjs with cc (the same developer tools that build Vault's Swift helpers).
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>

int main(int argc, char **argv) {
  if (argc < 4) { fprintf(stderr, "usage: pty <columns> <rows> <command> [arguments...]\n"); return 2; }
  struct winsize size = { .ws_row = (unsigned short)atoi(argv[2]), .ws_col = (unsigned short)atoi(argv[1]) };
  int master;
  pid_t child = forkpty(&master, NULL, NULL, &size);
  if (child < 0) { perror("forkpty"); return 2; }
  if (child == 0) { execvp(argv[3], argv + 3); perror(argv[3]); _exit(127); }
  signal(SIGPIPE, SIG_IGN);
  char buf[4096];
  int in_open = 1;
  for (;;) {
    struct pollfd fds[2] = { { .fd = master, .events = POLLIN }, { .fd = in_open ? 0 : -1, .events = POLLIN } };
    if (poll(fds, 2, -1) < 0) { if (errno == EINTR) continue; break; }
    if (fds[1].revents & (POLLIN | POLLHUP)) {
      ssize_t n = read(0, buf, sizeof buf);
      if (n <= 0) in_open = 0; else if (write(master, buf, (size_t)n) < 0) in_open = 0;
    }
    if (fds[0].revents & (POLLIN | POLLHUP | POLLERR)) {
      ssize_t n = read(master, buf, sizeof buf);
      if (n <= 0) break;   // the command and everything it started have closed the terminal
      if (write(1, buf, (size_t)n) < 0) { /* nobody is reading: keep draining so the command is not held up */ }
    }
  }
  int status = 0;
  while (waitpid(child, &status, 0) < 0 && errno == EINTR) {}
  return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + (WIFSIGNALED(status) ? WTERMSIG(status) : 0);
}
