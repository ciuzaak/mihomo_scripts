// Linux fixture: behaves like a native foreground daemon for /proc tests.
// No networking. -t rejects a marker, and a different marker fails only on restart.
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int contains(const char *file, const char *marker) {
    FILE *fp = fopen(file, "r");
    if (!fp) return 0;
    char line[256];
    while (fgets(line, sizeof line, fp)) {
        if (strstr(line, marker)) { fclose(fp); return 1; }
    }
    fclose(fp);
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "-v") == 0) {
        puts("Mihomo Meta " VERSION " linux amd64");
        return 0;
    }
    if (argc == 6 && strcmp(argv[1], "-t") == 0 && strcmp(argv[4], "-f") == 0)
        return contains(argv[5], "reject-config");
    if (strcmp(VERSION, "v4.0.0") == 0 || contains("config.yaml", "late-failure")) {
        sleep(1);
        return 1;
    }
    if (strcmp(VERSION, "v3.0.0") == 0 || contains("config.yaml", "fail-start"))
        return 1;
    for (;;) pause();
}
