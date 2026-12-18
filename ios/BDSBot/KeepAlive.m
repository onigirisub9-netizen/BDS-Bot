// iOS は裏に回ったアプリを数十秒で止める。音を鳴らしているアプリは止めないので、音の無い音を鳴らし続ける
// (ほかのアプリの音と混ぜる設定なので、Minecraft の音は止まらない)
#import "KeepAlive.h"
#import <AVFoundation/AVFoundation.h>

static AVAudioEngine *engine;
static AVAudioPlayerNode *player;

@implementation KeepAlive

+ (void)start {
    AVAudioSession *session = [AVAudioSession sharedInstance];
    [session setCategory:AVAudioSessionCategoryPlayback withOptions:AVAudioSessionCategoryOptionMixWithOthers error:nil];
    [session setActive:YES error:nil];
    engine = [AVAudioEngine new];
    player = [AVAudioPlayerNode new];
    AVAudioFormat *format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:44100 channels:1];
    AVAudioPCMBuffer *silence = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:44100];
    silence.frameLength = 44100; // 1秒の無音(中身は 0)
    [engine attachNode:player];
    [engine connect:player to:engine.mainMixerNode format:format];
    [engine startAndReturnError:nil];
    [player scheduleBuffer:silence atTime:nil options:AVAudioPlayerNodeBufferLoops completionHandler:nil];
    [player play];
    // 電話・ほかのアプリで止められたら、終わったあと鳴らし直す
    [[NSNotificationCenter defaultCenter] addObserverForName:AVAudioSessionInterruptionNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
        if ([n.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue] == AVAudioSessionInterruptionTypeEnded) {
            [session setActive:YES error:nil];
            [engine startAndReturnError:nil];
            [player play];
        }
    }];
}

@end
