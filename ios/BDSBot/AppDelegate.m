// アプリの起動: node(管理画面と bot)をスレッドで動かし、管理画面を WebView で開く
#import "AppDelegate.h"
#import "ViewController.h"
#import "NodeRunner.h"
#import "KeepAlive.h"

@implementation AppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    [NodeRunner start];
    // 裏に回っても(Minecraft を開いても)bot が切れないように
    [KeepAlive start];
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.window.rootViewController = [ViewController new];
    [self.window makeKeyAndVisible];
    return YES;
}

@end
