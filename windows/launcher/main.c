// BDS-Bot.exe の入り口(中身は小さいネイティブの起動役。Electron は使わない)。
// 同じフォルダの node\node.exe で app\web.js を動かし、終わるまで待つだけ。
// 管理画面は web.js 自身が、ふだん使っているブラウザで開く(windows/build.sh 参照)。
#include <windows.h>
#include <stdio.h>
#include <string.h>

static void setDefaultEnv(const char *name, const char *value) {
  char buf[4];
  if (GetEnvironmentVariableA(name, buf, sizeof(buf)) == 0 &&
      GetLastError() == ERROR_ENVVAR_NOT_FOUND) {
    SetEnvironmentVariableA(name, value);
  }
}

int main(void) {
  SetConsoleOutputCP(CP_UTF8);

  char exePath[MAX_PATH];
  GetModuleFileNameA(NULL, exePath, MAX_PATH);
  char *slash = strrchr(exePath, '\\');
  if (slash) *slash = '\0'; // exePath = このフォルダ

  char localAppData[MAX_PATH] = "";
  GetEnvironmentVariableA("LOCALAPPDATA", localAppData, MAX_PATH);

  char dataDir[MAX_PATH];
  if (GetEnvironmentVariableA("BOT_DATA_DIR", dataDir, MAX_PATH) == 0) {
    snprintf(dataDir, MAX_PATH, "%s\\BDS-Bot\\data", localAppData);
    SetEnvironmentVariableA("BOT_DATA_DIR", dataDir);
  }
  char parent[MAX_PATH];
  snprintf(parent, MAX_PATH, "%s\\BDS-Bot", localAppData);
  CreateDirectoryA(parent, NULL);
  CreateDirectoryA(dataDir, NULL);

  setDefaultEnv("OPEN_BROWSER", "1");

  printf("ログ・設定: %s\n", dataDir);

  char appDir[MAX_PATH];
  snprintf(appDir, MAX_PATH, "%s\\app", exePath);
  char cmdLine[MAX_PATH * 2];
  snprintf(cmdLine, sizeof(cmdLine), "\"%s\\node\\node.exe\" web.js", exePath);

  STARTUPINFOA si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  si.cb = sizeof(si);
  ZeroMemory(&pi, sizeof(pi));

  BOOL ok = CreateProcessA(
    NULL, cmdLine, NULL, NULL, TRUE, 0, NULL, appDir, &si, &pi
  );
  if (!ok) {
    printf("node.exe を起動できませんでした(エラー番号 %lu)\n", GetLastError());
    printf("\n(この窓を閉じてください)\n");
    system("pause >nul");
    return 1;
  }

  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD code = 0;
  GetExitCodeProcess(pi.hProcess, &code);
  CloseHandle(pi.hProcess);
  CloseHandle(pi.hThread);

  printf("\n(bot は止まりました。この窓を閉じてください)\n");
  system("pause >nul");
  return (int)code;
}
