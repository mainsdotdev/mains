#import "shortcut.h"
#import <QuartzCore/QuartzCore.h>

// Masks follow the rail SVGs' 24-point viewBox. The moving parts and the
// stationary outline share a template image to keep them aligned.
static const CGFloat Scale = 32.0 / 24.0;

static CALayer *IconPart(CGImageRef image, CGPoint center, CGPathRef region, BOOL outside) {
    CALayer *part = [CALayer layer];
    part.bounds = CGRectMake(0, 0, 32, 32);
    part.anchorPoint = CGPointMake(center.x / 24, center.y / 24);
    part.position = CGPointMake(center.x * Scale, center.y * Scale);
    CALayer *ink = [CALayer layer];
    ink.frame = part.bounds;
    ink.contents = (__bridge id)image;
    ink.minificationFilter = kCAFilterTrilinear;
    part.mask = ink;
    if (region) {
        CGMutablePathRef path = CGPathCreateMutable();
        if (outside) CGPathAddRect(path, NULL, part.bounds);
        CGPathAddPath(path, NULL, region);
        CAShapeLayer *clip = [CAShapeLayer layer];
        clip.frame = part.bounds;
        clip.contentsScale = 2;
        clip.path = path;
        clip.fillRule = kCAFillRuleEvenOdd;
        CGPathRelease(path);
        ink.mask = clip;
    }
    return part;
}

static CALayer *TerminalPart(CGImageRef image, CGRect rect, BOOL outside) {
    CGPathRef region = CGPathCreateWithRect(rect, NULL);
    CALayer *part = IconPart(image, CGPointMake(12, 12), region, outside);
    CGPathRelease(region);
    return part;
}

static void Animate(CALayer *layer, NSString *key, NSArray *values, NSArray *times, CFTimeInterval duration) {
    CAKeyframeAnimation *animation = [CAKeyframeAnimation animationWithKeyPath:key];
    animation.values = values;
    animation.keyTimes = times;
    animation.duration = duration;
    animation.calculationMode = kCAAnimationCubic;
    [layer addAnimation:animation forKey:key];
}

// The SVG's 24pt coordinates keep the tail in place while the upper contour swells.
static CGPoint ChatBubblePoint(CGPoint point, CGFloat width, CGFloat height, CGFloat flare) {
    const CGPoint tail = {3.2, 21.2};
    CGFloat upperWidth = width + flare * (tail.y - point.y) / 20;
    return CGPointMake((tail.x + (point.x - tail.x) * upperWidth) * Scale,
                       (tail.y + (point.y - tail.y) * height) * Scale);
}

static CGPathRef NewChatBubblePath(CGFloat width, CGFloat height, CGFloat flare) {
    const CGPoint curves[][3] = {
        {{17.523, 22}, {22, 17.523}, {22, 12}},
        {{22, 6.477}, {17.523, 2}, {12, 2}},
        {{6.477, 2}, {2, 6.477}, {2, 12}},
        {{2, 13.6}, {2.376, 15.112}, {3.043, 16.453}},
        {{3.221, 16.809}, {3.28, 17.216}, {3.177, 17.601}},
        {{2.979, 18.343}, {2.780, 19.085}, {2.582, 19.827}},
        {{2.324, 20.794}, {3.206, 21.676}, {4.173, 21.418}},
        {{4.915, 21.220}, {5.657, 21.021}, {6.399, 20.823}},
        {{6.784, 20.72}, {7.192, 20.778}, {7.548, 20.956}},
        {{8.929, 21.649}, {10.441, 22}, {12, 22}},
    };
    CGMutablePathRef path = CGPathCreateMutable();
    CGPoint start = ChatBubblePoint(CGPointMake(12, 22), width, height, flare);
    CGPathMoveToPoint(path, NULL, start.x, start.y);
    for (NSUInteger i = 0; i < sizeof(curves) / sizeof(curves[0]); i++) {
        CGPoint a = ChatBubblePoint(curves[i][0], width, height, flare);
        CGPoint b = ChatBubblePoint(curves[i][1], width, height, flare);
        CGPoint end = ChatBubblePoint(curves[i][2], width, height, flare);
        CGPathAddCurveToPoint(path, NULL, a.x, a.y, b.x, b.y, end.x, end.y);
    }
    CGPathCloseSubpath(path);
    return path;
}

static void InflateChatBubble(CAShapeLayer *bubble) {
    // Match the outline keyframes in new-menu.css. The stroke keeps its weight.
    const CGFloat shapes[][3] = {
        {.14, .20, .07}, {.29, .59, .18}, {.69, .88, .13}, {1.09, 1.08, .05}, {1.015, .98, -.02},
    };
    NSMutableArray *values = [NSMutableArray arrayWithObject:(__bridge id)bubble.path];
    for (NSUInteger i = 0; i < sizeof(shapes) / sizeof(shapes[0]); i++) {
        CGPathRef path = NewChatBubblePath(shapes[i][0], shapes[i][1], shapes[i][2]);
        [values addObject:(__bridge id)path];
        CGPathRelease(path);
    }
    [values addObject:(__bridge id)bubble.path];
    CAMediaTimingFunction *linear = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionLinear];
    CAMediaTimingFunction *easeOut = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    CAKeyframeAnimation *animation = [CAKeyframeAnimation animationWithKeyPath:@"path"];
    animation.values = values;
    animation.keyTimes = @[@0, @.12, @.33, @.55, @.77, @.90, @1];
    animation.timingFunctions = @[easeOut, linear, linear, easeOut, easeOut, easeOut];
    animation.duration = .56;
    [bubble addAnimation:animation forKey:@"inflate"];
}

@implementation MainsNewShortcut {
    CALayer *_icon, *_outline, *_detail, *_lid, *_cursor;
    CAShapeLayer *_chatBubble;
}

- (void)installIcon:(NSImage *)image fallback:(NSImage *)fallback {
    self.wantsLayer = YES;
    self.layer.cornerRadius = 10;
    self.layer.cornerCurve = kCACornerCurveContinuous;

    BOOL isChat = [self.identifier isEqual:@"chat"];
    CGImageRef bitmap = [image CGImageForProposedRect:NULL context:nil hints:nil];
    if (!bitmap && !isChat) {
        self.image = fallback;
        [self updateTint];
        return;
    }
    // Keep AppKit's normal title placement, focus, and button tracking.
    self.image = [[NSImage alloc] initWithSize:NSMakeSize(32, 32)];
    _icon = [CALayer layer];
    _icon.frame = CGRectMake(NSMidX(self.bounds) - 16, NSMidY(self.bounds) - 29, 32, 32);
    _icon.opacity = self.enabled ? 1 : .35;
    [self.layer addSublayer:_icon];
    CGPoint center = CGPointMake(12, 12);
    CGFloat radius = 0;
    if ([self.identifier isEqual:@"mate"]) {
        center.y = 11.75;
        radius = 6.6;
    } else if ([self.identifier isEqual:@"page"]) {
        center.y = 10;
        radius = 8.3;
    } else if ([self.identifier isEqual:@"browser"]) {
        radius = 7;
    }
    if (isChat) {
        _chatBubble = [CAShapeLayer layer];
        _chatBubble.frame = _icon.bounds;
        _chatBubble.fillColor = nil;
        _chatBubble.lineWidth = 1.5 * Scale;
        CGPathRef path = NewChatBubblePath(1, 1, 0);
        _chatBubble.path = path;
        CGPathRelease(path);
        [_icon addSublayer:_chatBubble];
    } else if ([self.identifier isEqual:@"terminal"]) {
        // Split the 32pt Bash icon between > and _ at pixel 27 of the 2x bitmap.
        CGRect prompt = CGRectMake(7, 7, 6.5, 10);
        CGRect cursor = CGRectMake(13.5, 7, 8, 10);
        _outline = TerminalPart(bitmap, CGRectUnion(prompt, cursor), YES);
        _detail = TerminalPart(bitmap, prompt, NO);
        _cursor = TerminalPart(bitmap, cursor, NO);
        [_icon addSublayer:_cursor];
    } else if (radius) {
        CGRect bounds = CGRectMake((center.x - radius) * Scale, (center.y - radius) * Scale,
                                   radius * 2 * Scale, radius * 2 * Scale);
        CGPathRef region = CGPathCreateWithEllipseInRect(bounds, NULL);
        _outline = IconPart(bitmap, center, region, YES);
        _detail = IconPart(bitmap, center, region, NO);
        CGPathRelease(region);
    } else {
        // Playbook sends a small pulse from the diamond to the play node.
        _outline = IconPart(bitmap, center, NULL, YES);
        _detail = [CALayer layer];
        _detail.bounds = CGRectMake(0, 0, 3.6, 3.6);
        _detail.cornerRadius = 1.8;
        _detail.position = CGPointMake(18 * Scale, 6 * Scale);
        _detail.opacity = 0;
    }
    if (_outline) [_icon addSublayer:_outline];
    if (_detail) [_icon addSublayer:_detail];
    if ([self.identifier isEqual:@"mate"]) {
        _lid = [CALayer layer];
        _lid.frame = CGRectMake(9, center.y * Scale - 1, 14, 2);
        _lid.cornerRadius = 1;
        _lid.opacity = 0;
        [_icon addSublayer:_lid];
    }
    [self updateTint];
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingInVisibleRect | NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways
        owner:self userInfo:nil]];
}

- (void)updateTint {
    // CALayer stores fixed colors. Outside drawing, AppKit's current appearance
    // can still be the previous theme when the popover opens.
    [self.effectiveAppearance performAsCurrentDrawingAppearance:^{
        CGColorRef tint = NSColor.labelColor.CGColor;
        _outline.backgroundColor = tint;
        _chatBubble.strokeColor = tint;
        _detail.backgroundColor = tint;
        _lid.backgroundColor = tint;
        _cursor.backgroundColor = tint;
        self.layer.backgroundColor = self.state == NSControlStateValueOn
            ? [NSColor.labelColor colorWithAlphaComponent:.06].CGColor : nil;
    }];
}

- (void)viewDidChangeEffectiveAppearance {
    [super viewDidChangeEffectiveAppearance];
    [self updateTint];
}

- (void)setChosen:(BOOL)chosen {
    self.state = chosen ? NSControlStateValueOn : NSControlStateValueOff;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [self updateTint];
    [CATransaction commit];
}

- (void)setHovered:(BOOL)hovered {
    if (!_icon || !self.enabled || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return;
    if (_chatBubble) {
        if (hovered) InflateChatBubble(_chatBubble);
        return;
    }
    if (_cursor) {
        if (hovered) {
            Animate(_detail, @"transform.translation.x", @[@0, @2, @0, @0], @[@0, @.45, @.85, @1], .36);
            Animate(_cursor, @"opacity", @[@1, @0, @0, @1], @[@0, @.2, @.65, @1], .36);
        }
        return;
    }
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    NSNumber *scale = [_icon.presentationLayer ?: _icon valueForKeyPath:@"transform.scale"];
    NSNumber *target = hovered ? @1.1 : @1;
    [_icon setValue:target forKeyPath:@"transform.scale"];
    Animate(_icon, @"transform.scale", @[scale, target], nil, .12);
    if ([self.identifier isEqual:@"browser"]) {
        NSString *rotation = @"transform.rotation.z";
        NSNumber *angle = [_detail.presentationLayer ?: _detail valueForKeyPath:rotation];
        [_detail setValue:hovered ? @1.45 : @0 forKeyPath:rotation];
        if (hovered) {
            Animate(_detail, rotation, @[angle, @1.91, @1.29, @1.51, @1.45], @[@0, @.46, @.7, @.87, @1], .36);
        } else {
            Animate(_detail, rotation, @[angle, @0], nil, .14);
        }
    } else if (hovered && [self.identifier isEqual:@"mate"]) {
        Animate(_detail, @"transform.scale.y", @[@1, @.08, @.08, @1], @[@0, @.36, @.48, @1], .22);
        Animate(_lid, @"opacity", @[@0, @0, @1, @1, @0, @0], @[@0, @.21, @.35, @.5, @.65, @1], .22);
    } else if (hovered && [self.identifier isEqual:@"page"]) {
        Animate(_detail, @"transform.rotation.z", @[@0, @(2 * M_PI)], nil, .4);
    } else if (hovered) {
        Animate(_detail, @"position.y", @[@(6 * Scale), @(18 * Scale)], nil, .27);
        Animate(_detail, @"opacity", @[@0, @1, @1, @0], @[@0, @.13, @.86, @1], .27);
        Animate(_detail, @"transform.scale.y", @[@.5, @1.45, @.6], nil, .27);
    }
    [CATransaction commit];
}

- (void)mouseEntered:(NSEvent *)event { [self setHovered:YES]; }
- (void)mouseExited:(NSEvent *)event { [self setHovered:NO]; }
@end
