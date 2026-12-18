// 管理画面(http://127.0.0.1:8080)をアプリの中に表示する。node が立ち上がるまでは、開けるまで開き直す
// microsoft.com/link など外のページは Safari で開く
#import "ViewController.h"
#import <WebKit/WebKit.h>

static NSString *const PANEL = @"http://127.0.0.1:8080/";

@interface ViewController () <WKNavigationDelegate, WKUIDelegate>
@property (strong, nonatomic) WKWebView *web;
@property (strong, nonatomic) UILabel *status;
@property (assign, nonatomic) int tries;
@end

@implementation ViewController

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = [UIColor systemBackgroundColor];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.allowsInlineMediaPlayback = YES;
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    // 管理画面に「どの端末か」を教える(画面の並べ方は adaptive.js が、画面の大きさで自動で変える)
    WKUserScript *info = [[WKUserScript alloc] initWithSource:[self deviceScript] injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES];
    [config.userContentController addUserScript:info];
    self.web = [[WKWebView alloc] initWithFrame:self.view.bounds configuration:config];
    self.web.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    self.web.navigationDelegate = self;
    self.web.UIDelegate = self;
    self.web.hidden = YES;
    // 切り欠き・ホームバーの所まで使う(よける場所は画面の CSS の safe-area で決める)
    self.web.scrollView.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    self.web.allowsBackForwardNavigationGestures = YES;
    [self.view addSubview:self.web];

    self.status = [UILabel new];
    self.status.text = @"bot の管理画面を起動しています…";
    self.status.textAlignment = NSTextAlignmentCenter;
    self.status.numberOfLines = 0;
    self.status.frame = self.view.bounds;
    self.status.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    [self.view addSubview:self.status];
    [self load];
}

// iphone / ipad / mac(Apple シリコンの Mac で動かしたとき)/ fold(開いた折りたたみの iPhone)
- (NSString *)deviceName {
    if (@available(iOS 14.0, *)) {
        if ([NSProcessInfo processInfo].isiOSAppOnMac || [NSProcessInfo processInfo].isMacCatalystApp) return @"mac";
    }
    UIUserInterfaceIdiom idiom = [UIDevice currentDevice].userInterfaceIdiom;
    if (idiom == UIUserInterfaceIdiomPad) return @"ipad";
    CGSize s = [UIScreen mainScreen].bounds.size;
    if (idiom == UIUserInterfaceIdiomPhone && MIN(s.width, s.height) >= 600) return @"fold";
    return @"iphone";
}

- (NSString *)deviceScript {
    return [NSString stringWithFormat:@"window.BDS_NATIVE={platform:'ios',device:'%@'};if(window.BDS_applyLayout)window.BDS_applyLayout();", [self deviceName]];
}

// 向きを変えた・分割した・折りたたみを開いた・Mac でウインドウの大きさを変えた
- (void)viewWillTransitionToSize:(CGSize)size withTransitionCoordinator:(id<UIViewControllerTransitionCoordinator>)coordinator {
    [super viewWillTransitionToSize:size withTransitionCoordinator:coordinator];
    [coordinator animateAlongsideTransition:nil completion:^(id<UIViewControllerTransitionCoordinatorContext> c) {
        [self.web evaluateJavaScript:[self deviceScript] completionHandler:nil];
    }];
}

- (void)load {
    [self.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:PANEL]]];
}

- (void)retry {
    self.tries++;
    if (self.tries > 120) {
        self.status.text = @"管理画面が起動しませんでした。アプリを開き直してください";
        return;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ [self load]; });
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    self.web.hidden = NO;
    self.status.hidden = YES;
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (self.web.hidden) [self retry];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url = action.request.URL;
    NSString *host = url.host.lowercaseString ?: @"";
    if ([url.scheme hasPrefix:@"http"] && ([host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"])) {
        decisionHandler(WKNavigationActionPolicyAllow);
        return;
    }
    // bdsbot://(Android の視点の画面)はまだ無い。http(s) の外のページは Safari で
    if ([url.scheme hasPrefix:@"http"]) [[UIApplication sharedApplication] openURL:url options:@{} completionHandler:nil];
    decisionHandler(WKNavigationActionPolicyCancel);
}

// target="_blank" のリンク
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)windowFeatures {
    if (action.request.URL) [[UIApplication sharedApplication] openURL:action.request.URL options:@{} completionHandler:nil];
    return nil;
}

// prompt()(コピーできないときにコードを出す)・alert・confirm
- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler {
    UIAlertController *a = [UIAlertController alertControllerWithTitle:nil message:message preferredStyle:UIAlertControllerStyleAlert];
    [a addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:^(UIAlertAction *x) { completionHandler(); }]];
    [self presentViewController:a animated:YES completion:nil];
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))completionHandler {
    UIAlertController *a = [UIAlertController alertControllerWithTitle:nil message:message preferredStyle:UIAlertControllerStyleAlert];
    [a addAction:[UIAlertAction actionWithTitle:@"キャンセル" style:UIAlertActionStyleCancel handler:^(UIAlertAction *x) { completionHandler(NO); }]];
    [a addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:^(UIAlertAction *x) { completionHandler(YES); }]];
    [self presentViewController:a animated:YES completion:nil];
}

- (void)webView:(WKWebView *)webView runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt defaultText:(NSString *)defaultText initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSString *))completionHandler {
    UIAlertController *a = [UIAlertController alertControllerWithTitle:nil message:prompt preferredStyle:UIAlertControllerStyleAlert];
    [a addTextFieldWithConfigurationHandler:^(UITextField *f) { f.text = defaultText; }];
    [a addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:^(UIAlertAction *x) { completionHandler(a.textFields.firstObject.text); }]];
    [self presentViewController:a animated:YES completion:nil];
}

@end
