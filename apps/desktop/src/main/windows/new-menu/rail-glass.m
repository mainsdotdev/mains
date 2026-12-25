#import <AppKit/AppKit.h>
#include <node_api.h>

static NSPanel *railPanel;
static NSImageView *railControls;

static void HideRail(void) {
    [railPanel.parentWindow removeChildWindow:railPanel];
    [railPanel close];
    railPanel = nil;
    railControls = nil;
}

static BOOL ShowRail(NSView *host, NSRect bounds, NSData *png) {
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 260000
    if (@available(macOS 26.0, *)) {
        NSWindow *parent = host.window;
        NSImage *image = [[NSImage alloc] initWithData:png];
        if (!parent.visible || !image) return NO;

        // Renderer bounds are relative to the top-left of the content view.
        bounds.origin.x += NSMinX(host.bounds);
        bounds.origin.y = host.isFlipped ? NSMinY(host.bounds) + bounds.origin.y
            : NSMaxY(host.bounds) - NSMaxY(bounds);
        NSRect frame = [parent convertRectToScreen:[host convertRect:bounds toView:nil]];
        // PNG pixels are at 2×. Give AppKit the logical size so the glass
        // doesn't grow to match the image's intrinsic pixel dimensions.
        image.size = frame.size;
        if (railPanel && railPanel.parentWindow != parent) HideRail();
        if (!railPanel) {
            // A child panel lets AppKit sample the Electron window below it and
            // passes clicks, scrolling and focus through to the live HTML controls.
            railPanel = [[NSPanel alloc] initWithContentRect:frame
                styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                backing:NSBackingStoreBuffered defer:NO];
            railPanel.opaque = NO;
            railPanel.releasedWhenClosed = NO;
            railPanel.backgroundColor = NSColor.clearColor;
            railPanel.ignoresMouseEvents = YES;
            railPanel.hidesOnDeactivate = NO;
            railPanel.animationBehavior = NSWindowAnimationBehaviorNone;
            railPanel.collectionBehavior = NSWindowCollectionBehaviorFullScreenAuxiliary;
            NSGlassEffectView *glass = [[NSGlassEffectView alloc] initWithFrame:NSMakeRect(0, 0, NSWidth(frame), NSHeight(frame))];
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 270000
            if (@available(macOS 27.0, *)) glass.effectIsInteractive = NO;
#endif
            NSView *content = [[NSView alloc] initWithFrame:glass.bounds];
            railControls = [[NSImageView alloc] initWithFrame:content.bounds];
            railControls.imageScaling = NSImageScaleAxesIndependently;
            railControls.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
            [content addSubview:railControls];
            glass.contentView = content;
            railPanel.contentView = glass;
            railControls.image = image;
            glass.cornerRadius = NSWidth(frame) / 2;
            [parent addChildWindow:railPanel ordered:NSWindowAbove];
        } else {
            railControls.image = image;
            ((NSGlassEffectView *)railPanel.contentView).cornerRadius = NSWidth(frame) / 2;
            if (!NSEqualRects(railPanel.frame, frame)) [railPanel setFrame:frame display:YES];
        }
        return YES;
    }
#endif
    return NO;
}

static napi_value Update(napi_env env, napi_callback_info info) {
    size_t argc = 6, handleSize = 0, length = 0;
    napi_value args[6], result;
    void *handle = NULL, *bytes = NULL;
    double x, y, width, height;
    napi_get_cb_info(env, info, &argc, args, NULL, NULL);
    BOOL shown = NO;
    if (argc == 6 && NSThread.isMainThread &&
        napi_get_buffer_info(env, args[0], &handle, &handleSize) == napi_ok && handleSize == sizeof(NSView *) &&
        napi_get_value_double(env, args[1], &x) == napi_ok && napi_get_value_double(env, args[2], &y) == napi_ok &&
        napi_get_value_double(env, args[3], &width) == napi_ok && napi_get_value_double(env, args[4], &height) == napi_ok &&
        napi_get_buffer_info(env, args[5], &bytes, &length) == napi_ok) {
        NSView *host = (__bridge NSView *)*(void **)handle;
        shown = ShowRail(host, NSMakeRect(x, y, width, height), [NSData dataWithBytes:bytes length:length]);
    }
    if (!shown) HideRail();
    napi_get_boolean(env, shown, &result);
    return result;
}

static napi_value Close(napi_env env, napi_callback_info info) {
    HideRail();
    return NULL;
}

void RegisterNavigationRailGlass(napi_env env, napi_value exports) {
    napi_property_descriptor methods[] = {
        {"updateRailGlass", NULL, Update, NULL, NULL, NULL, napi_default, NULL},
        {"closeRailGlass", NULL, Close, NULL, NULL, NULL, napi_default, NULL},
    };
    napi_define_properties(env, exports, sizeof methods / sizeof *methods, methods);
}
