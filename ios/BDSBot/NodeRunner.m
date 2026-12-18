// node を1回だけ動かす(nodejs-mobile。node_start は終わるまで戻らないので、専用のスレッドで)
// 入り口は nodejs-project/main.js。書くファイルの場所(書類のフォルダ)を引数で渡す
#import "NodeRunner.h"
#import <NodeMobile/NodeMobile.h>

@implementation NodeRunner

+ (void)start {
    static BOOL started = NO;
    if (started) return;
    started = YES;
    NSThread *thread = [[NSThread alloc] initWithTarget:self selector:@selector(run) object:nil];
    // node は深い呼び出しをするので、スタックを大きくする(既定の 512KB では足りない)
    thread.stackSize = 4 * 1024 * 1024;
    [thread start];
}

+ (void)run {
    NSString *main = [[NSBundle mainBundle] pathForResource:@"main" ofType:@"js" inDirectory:@"nodejs-project"];
    NSString *docs = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES).firstObject;
    NSArray<NSString *> *args = @[@"node", main, docs];
    // node_start には、ひと続きのメモリに並べた引数を渡す(node がそのまま使う)
    size_t total = 0;
    for (NSString *a in args) total += strlen(a.UTF8String) + 1;
    char *block = calloc(total, 1);
    char **argv = calloc(args.count + 1, sizeof(char *));
    char *p = block;
    for (NSUInteger i = 0; i < args.count; i++) {
        const char *s = args[i].UTF8String;
        strcpy(p, s);
        argv[i] = p;
        p += strlen(s) + 1;
    }
    node_start((int)args.count, argv);
}

@end
