#import <AppKit/AppKit.h>

@interface MainsNewShortcut : NSButton
- (void)installIcon:(NSImage *)image fallback:(NSImage *)fallback;
- (void)setChosen:(BOOL)chosen;
@end
