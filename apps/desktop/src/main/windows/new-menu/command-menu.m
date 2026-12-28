#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include <node_api.h>

static const CGFloat PanelRadius = 26;
static const CGFloat PanelWidth = 750;
static const CGFloat PanelHeight = 476;
static const CGFloat PanelTopInset = 148;
static const CGFloat HeaderHeight = 62;
static const CGFloat FooterHeight = 53;
static const CGFloat EdgeFade = 20;
static const CGFloat EdgeMaterialOpacity = .38;
static const CGFloat GroupRowHeight = 26;
static const CGFloat ResultRowHeight = 41;
static const CGFloat ActionRowHeight = 37;
static const CGFloat ResultTitleSize = 13;
static const CGFloat DockWidth = 244;
static const CGFloat DockHeight = 40;
static const CGFloat DockVerticalPadding = 3;
static const CGFloat DockKeySize = 18;
static const CGFloat DockKeySpacing = 3;
static const CGFloat ActionsMinWidth = 260;
static const CGFloat ActionsMaxWidth = 300;
static const CGFloat ActionRowPadding = 76;
static const CGFloat ActionHeaderHeight = 38;
static NSString *const ActionsEntrance = @"commandActionsEntrance";

@interface MainsCommandPanel : NSPanel
@property(nonatomic, copy) BOOL (^handleEvent)(NSEvent *event);
@end

@implementation MainsCommandPanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }
- (void)sendEvent:(NSEvent *)event {
    if (self.handleEvent && self.handleEvent(event)) return;
    [super sendEvent:event];
}
@end

static NSTextField *Text(NSString *text, CGFloat size, NSFontWeight weight, NSColor *color) {
    NSTextField *label = [NSTextField labelWithString:text ?: @""];
    label.font = [NSFont systemFontOfSize:size weight:weight];
    label.textColor = color;
    label.lineBreakMode = NSLineBreakByTruncatingTail;
    label.maximumNumberOfLines = 1;
    return label;
}

static NSImage *Symbol(NSString *name, CGFloat size) {
    return [[NSImage imageWithSystemSymbolName:name accessibilityDescription:nil]
        imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:size weight:NSFontWeightMedium]];
}

static NSImage *MenuImage(NSString *encoded, CGFloat size, BOOL monochrome) {
    if (![encoded isKindOfClass:NSString.class]) return nil;
    NSData *png = [[NSData alloc] initWithBase64EncodedString:encoded options:0];
    NSImage *image = png ? [[NSImage alloc] initWithData:png] : nil;
    image.size = NSMakeSize(size, size);
    image.template = monochrome;
    return image;
}

static NSColor *SurfaceTint(BOOL dark, BOOL inset) {
    return dark ? [NSColor colorWithWhite:.08 alpha:inset ? .48 : .32]
                : [NSColor colorWithWhite:1 alpha:inset ? .30 : .16];
}

static NSView *Surface(NSView *content, CGFloat radius, NSColor *tint, BOOL inset) {
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 260000
    if (@available(macOS 26.0, *)) {
        NSGlassEffectView *glass = [[NSGlassEffectView alloc] initWithFrame:content.frame];
        glass.cornerRadius = radius;
        glass.tintColor = tint;
        glass.contentView = content;
        return glass;
    }
#endif
    NSVisualEffectView *vibrancy = [[NSVisualEffectView alloc] initWithFrame:content.frame];
    vibrancy.material = NSVisualEffectMaterialPopover;
    vibrancy.blendingMode = inset ? NSVisualEffectBlendingModeWithinWindow : NSVisualEffectBlendingModeBehindWindow;
    vibrancy.state = NSVisualEffectStateActive;
    vibrancy.wantsLayer = YES;
    vibrancy.layer.cornerRadius = radius;
    vibrancy.layer.masksToBounds = YES;
    [vibrancy addSubview:content];
    return vibrancy;
}

static CATransform3D ActionsScale(CALayer *layer, CGFloat scale) {
    // Scale from the bottom right without moving AppKit's layout anchor.
    CGFloat x = (1 - scale) * NSWidth(layer.bounds) * (1 - layer.anchorPoint.x);
    CGFloat y = (scale - 1) * NSHeight(layer.bounds) * layer.anchorPoint.y;
    return CATransform3DScale(CATransform3DMakeTranslation(x, y, 0), scale, scale, 1);
}

static void AnimateActionsEntrance(NSView *surface, BOOL reduceMotion) {
    CALayer *layer = surface.layer;
    CAMediaTimingFunction *ease = [CAMediaTimingFunction functionWithControlPoints:.22 :1 :.36 :1];
    CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
    fade.fromValue = @0;
    fade.toValue = @1;
    fade.duration = reduceMotion ? .12 : .175;
    fade.timingFunction = ease;

    CAAnimationGroup *entrance = [CAAnimationGroup animation];
    entrance.duration = reduceMotion ? .12 : .25;
    entrance.animations = @[fade];
    if (!reduceMotion) {
        CAKeyframeAnimation *expand = [CAKeyframeAnimation animationWithKeyPath:@"transform"];
        expand.duration = entrance.duration;
        expand.values = @[
            [NSValue valueWithCATransform3D:ActionsScale(layer, .85)],
            [NSValue valueWithCATransform3D:ActionsScale(layer, 1.008)],
            [NSValue valueWithCATransform3D:CATransform3DIdentity],
        ];
        expand.keyTimes = @[@0, @.7, @1];
        expand.timingFunctions = @[ease, [CAMediaTimingFunction functionWithControlPoints:.34 :1.56 :.64 :1]];
        entrance.animations = @[fade, expand];
    }
    [layer addAnimation:entrance forKey:ActionsEntrance];
}

@interface MainsCommandEdge : NSVisualEffectView
@property(nonatomic, weak) NSScrollView *scroll;
@property(nonatomic) BOOL atTop;
@end

@implementation MainsCommandEdge
- (NSView *)hitTest:(NSPoint)point {
    NSPoint local = [self convertPoint:point fromView:self.superview];
    NSRect edge = self.bounds;
    edge.size.height -= EdgeFade;
    if (self.atTop) edge.origin.y += EdgeFade;
    return NSMouseInRect(local, edge, self.isFlipped) ? [super hitTest:point] : nil;
}

- (void)scrollWheel:(NSEvent *)event { [self.scroll scrollWheel:event]; }
@end

@interface MainsCommandScrollView : NSScrollView
@end

@implementation MainsCommandScrollView
- (void)layout {
    [super layout];
    NSEdgeInsets insets = self.contentInsets;
    CGFloat height = NSHeight(self.bounds);
    if (height <= insets.top + insets.bottom) return;
    CAGradientLayer *mask = (CAGradientLayer *)self.layer.mask;
    if (!mask) {
        mask = [CAGradientLayer layer];
        CGColorRef clear = NSColor.clearColor.CGColor;
        CGColorRef solid = NSColor.blackColor.CGColor;
        mask.colors = @[(__bridge id)clear, (__bridge id)clear, (__bridge id)solid,
                        (__bridge id)solid, (__bridge id)clear, (__bridge id)clear];
        self.layer.mask = mask;
    }
    // Fade the rows themselves so the lighter blur can sit over the same glass.
    CGFloat bottom = insets.bottom / height;
    CGFloat top = insets.top / height;
    CGFloat fade = (EdgeFade - 4) / height;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    mask.frame = self.layer.bounds;
    mask.locations = @[@0, @(top - fade), @(top), @(1 - bottom), @(1 - bottom + fade), @1];
    [CATransaction commit];
}
@end

static NSView *ScrollEdge(NSRect frame, NSScrollView *scroll, BOOL atTop) {
    MainsCommandEdge *edge = [[MainsCommandEdge alloc] initWithFrame:frame];
    edge.scroll = scroll;
    edge.atTop = atTop;
    edge.autoresizingMask = NSViewWidthSizable | (atTop ? NSViewMinYMargin : 0);
    edge.blendingMode = NSVisualEffectBlendingModeWithinWindow;
    edge.material = NSVisualEffectMaterialHeaderView;
    edge.state = NSVisualEffectStateActive;
    edge.maskImage = [NSImage imageWithSize:NSMakeSize(1, NSHeight(frame)) flipped:NO drawingHandler:^BOOL(NSRect rect) {
        NSColor *opacity = [NSColor.blackColor colorWithAlphaComponent:EdgeMaterialOpacity];
        NSRect solid = rect;
        solid.size.height -= EdgeFade;
        if (atTop) solid.origin.y += EdgeFade;
        [opacity setFill];
        NSRectFill(solid);
        NSRect fade = NSMakeRect(0, atTop ? 0 : NSMaxY(solid), NSWidth(rect), EdgeFade);
        NSGradient *gradient = [[NSGradient alloc] initWithStartingColor:NSColor.clearColor endingColor:opacity];
        [gradient drawInRect:fade angle:atTop ? 90 : -90];
        return YES;
    }];
    return edge;
}

@interface MainsCommandDockButton : NSButton
@property(nonatomic, copy) NSArray<NSString *> *keys;
@property(nonatomic, getter=isHovered) BOOL hovered;
@end

@implementation MainsCommandDockButton
- (void)setHovered:(BOOL)hovered {
    if (_hovered == hovered) return;
    _hovered = hovered;
    self.needsDisplay = YES;
}

- (void)drawRect:(NSRect)dirtyRect {
    NSRect bounds = self.bounds;
    if (self.enabled && (self.hovered || self.highlighted)) {
        [[NSColor.labelColor colorWithAlphaComponent:self.highlighted ? .12 : .07] setFill];
        NSRect fill = NSInsetRect(bounds, 1, 1);
        CGFloat radius = NSHeight(fill) / 2;
        [[NSBezierPath bezierPathWithRoundedRect:fill xRadius:radius yRadius:radius] fill];
    }

    NSDictionary *titleStyle = @{
        NSFontAttributeName: self.font,
        NSForegroundColorAttributeName: self.enabled ? NSColor.labelColor : NSColor.tertiaryLabelColor,
    };
    NSDictionary *keyStyle = @{
        NSFontAttributeName: [NSFont systemFontOfSize:11 weight:NSFontWeightSemibold],
        NSForegroundColorAttributeName: self.enabled ? NSColor.secondaryLabelColor : NSColor.tertiaryLabelColor,
    };
    NSSize titleSize = [self.title sizeWithAttributes:titleStyle];
    CGFloat keyStartGap = self.keys.count ? 7 : 0;
    CGFloat keysWidth = self.keys.count * DockKeySize + MAX((NSInteger)self.keys.count - 1, 0) * DockKeySpacing;
    CGFloat x = round(NSMidX(bounds) - (titleSize.width + keyStartGap + keysWidth) / 2);
    [self.title drawAtPoint:NSMakePoint(x, round(NSMidY(bounds) - titleSize.height / 2)) withAttributes:titleStyle];
    x = round(x + titleSize.width + keyStartGap);

    NSColor *stroke = [NSColor.labelColor colorWithAlphaComponent:self.enabled ? .23 : .13];
    for (NSString *key in self.keys) {
        NSRect cap = NSMakeRect(x, round(NSMidY(bounds) - DockKeySize / 2), DockKeySize, DockKeySize);
        NSBezierPath *outline = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(cap, .5, .5) xRadius:5 yRadius:5];
        outline.lineWidth = 1;
        [stroke setStroke];
        [outline stroke];
        NSSize size = [key sizeWithAttributes:keyStyle];
        [key drawAtPoint:NSMakePoint(round(NSMidX(cap) - size.width / 2), round(NSMidY(cap) - size.height / 2))
           withAttributes:keyStyle];
        x += DockKeySize + DockKeySpacing;
    }
}
@end

static MainsCommandDockButton *DockButton(NSString *title, NSArray<NSString *> *keys, NSRect frame, id target, SEL action) {
    MainsCommandDockButton *button = [[MainsCommandDockButton alloc] initWithFrame:frame];
    button.title = title;
    button.keys = keys;
    button.target = target;
    button.action = action;
    [button setButtonType:NSButtonTypeMomentaryPushIn];
    button.bordered = NO;
    button.bezelStyle = NSBezelStyleRegularSquare;
    button.focusRingType = NSFocusRingTypeNone;
    button.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
    return button;
}

@interface MainsCommandRow : NSTableRowView
@property(nonatomic, getter=isHovered) BOOL hovered;
@end

@implementation MainsCommandRow
- (void)setHovered:(BOOL)hovered {
    if (_hovered == hovered) return;
    _hovered = hovered;
    self.needsDisplay = YES;
}

- (void)drawBackgroundInRect:(NSRect)dirtyRect {
    [super drawBackgroundInRect:dirtyRect];
    if (!self.hovered || self.selected) return;
    [[NSColor.labelColor colorWithAlphaComponent:.055] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 1, 2) xRadius:9 yRadius:9] fill];
}

- (NSBackgroundStyle)interiorBackgroundStyle {
    // Our neutral selection fill stays light in Aqua, so keep the standard label colors.
    NSAppearanceName appearance = [self.effectiveAppearance bestMatchFromAppearancesWithNames:@[
        NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
    ]];
    return [appearance isEqualToString:NSAppearanceNameAqua]
        ? NSBackgroundStyleNormal : [super interiorBackgroundStyle];
}

- (void)drawSelectionInRect:(NSRect)dirtyRect {
    if (self.selectionHighlightStyle == NSTableViewSelectionHighlightStyleNone) return;
    [NSColor.quaternaryLabelColor setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 1, 2) xRadius:9 yRadius:9] fill];
}
@end

@interface MainsCommandMenu : NSObject <NSWindowDelegate, NSTextFieldDelegate, NSTableViewDataSource, NSTableViewDelegate>
@property(nonatomic) MainsCommandPanel *panel;
@property(nonatomic, weak) NSWindow *parent;
@property(nonatomic, weak) NSResponder *previousResponder;
@property(nonatomic) NSView *body;
@property(nonatomic) NSTextField *search;
@property(nonatomic) NSTextField *actionHeading;
@property(nonatomic) NSTextField *status;
@property(nonatomic) NSTableView *table;
@property(nonatomic) NSTableView *actionTable;
@property(nonatomic) NSView *actionSurface;
@property(nonatomic) NSView *dock;
@property(nonatomic) MainsCommandDockButton *openButton;
@property(nonatomic) MainsCommandDockButton *actionsButton;
@property(nonatomic) NSProgressIndicator *spinner;
@property(nonatomic) NSArray<NSDictionary *> *rows;
@property(nonatomic) NSArray<NSDictionary *> *actionRows;
@property(nonatomic, weak) MainsCommandRow *hoveredRow;
@property(nonatomic) NSTrackingArea *pointerTrackingArea;
@property(nonatomic, copy) NSString *actionTarget;
@property(nonatomic, copy) NSString *query;
@property(nonatomic) NSInteger revision;
@property(nonatomic, copy) NSString *shortcut;
@property(nonatomic) napi_threadsafe_function callback;
- (BOOL)showForWindow:(NSWindow *)parent request:(NSDictionary *)request;
- (void)applySnapshot:(NSDictionary *)snapshot;
- (void)finishWithChoice:(NSString *)choice restoreFocus:(BOOL)restore notify:(BOOL)notify;
@end

static MainsCommandMenu *activeMenu;

@implementation MainsCommandMenu

- (NSRect)panelFrame {
    NSRect parent = _parent.frame;
    NSRect available = _parent.screen ? NSIntersectionRect(parent, _parent.screen.visibleFrame) : parent;
    if (NSIsEmptyRect(available)) available = parent;
    CGFloat width = MAX(280, MIN(PanelWidth, NSWidth(available) - 32));
    CGFloat height = MAX(210, MIN(PanelHeight, NSHeight(available) - 36));
    CGFloat topSpace = MAX(12, MIN(PanelTopInset, (NSHeight(available) - height) * .30));
    return NSMakeRect(round(NSMidX(available) - width / 2),
                      round(NSMaxY(available) - topSpace - height), width, height);
}

- (BOOL)showForWindow:(NSWindow *)parent request:(NSDictionary *)request {
    _parent = parent;
    _previousResponder = parent.firstResponder;
    _query = @"";
    _shortcut = [request[@"shortcut"] isKindOfClass:NSString.class] ? request[@"shortcut"] : nil;
    BOOL dark = [request[@"dark"] boolValue];
    NSRect frame = [self panelFrame];
    _panel = [[MainsCommandPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    _panel.delegate = self;
    _panel.title = @"Search Mains";
    _panel.accessibilityLabel = @"Search Mains";
    _panel.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    _panel.opaque = NO;
    // The glass already draws a rounded rim. A window shadow also outlines the rectangular frame.
    _panel.hasShadow = NO;
    _panel.backgroundColor = NSColor.clearColor;
    _panel.releasedWhenClosed = NO;
    _panel.acceptsMouseMovedEvents = YES;
    _panel.animationBehavior = NSWindowAnimationBehaviorNone;
    _panel.collectionBehavior = NSWindowCollectionBehaviorFullScreenAuxiliary;
    __weak MainsCommandMenu *weakSelf = self;
    _panel.handleEvent = ^BOOL(NSEvent *event) { return [weakSelf handleEvent:event]; };

    CGFloat width = NSWidth(frame), height = NSHeight(frame);
    NSView *body = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, width, height)];
    body.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    body.wantsLayer = YES;
    body.layer.cornerRadius = PanelRadius;
    body.layer.masksToBounds = YES;
    _body = body;
    [self installPointerTracking];

    NSScrollView *scroll = [[MainsCommandScrollView alloc] initWithFrame:NSInsetRect(body.bounds, 8, 0)];
    scroll.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    scroll.wantsLayer = YES;
    scroll.drawsBackground = NO;
    scroll.hasVerticalScroller = YES;
    scroll.autohidesScrollers = YES;
    scroll.automaticallyAdjustsContentInsets = NO;
    scroll.contentInsets = NSEdgeInsetsMake(HeaderHeight, 0, FooterHeight + 4, 0);
    scroll.scrollerInsets = NSEdgeInsetsMake(HeaderHeight, 0, FooterHeight, 0);
    _table = [self createTableIn:scroll label:@"Search results"];
    _table.refusesFirstResponder = YES;
    _table.doubleAction = @selector(chooseClickedRow:);
    [body addSubview:scroll];
    [body addSubview:ScrollEdge(NSMakeRect(0, height - HeaderHeight - EdgeFade, width, HeaderHeight + EdgeFade), scroll, YES)];
    [body addSubview:ScrollEdge(NSMakeRect(0, 0, width, FooterHeight + EdgeFade), scroll, NO)];

    NSImage *logo = MenuImage(request[@"logo"], 24, YES);
    NSImageView *mark = [NSImageView imageViewWithImage:logo ?: Symbol(@"magnifyingglass", 21)];
    mark.frame = NSMakeRect(22, height - 43, 24, 24);
    mark.contentTintColor = NSColor.secondaryLabelColor;
    mark.autoresizingMask = NSViewMinYMargin;
    [body addSubview:mark];

    _search = [NSTextField new];
    _search.font = [NSFont systemFontOfSize:18 weight:NSFontWeightRegular];
    _search.delegate = self;
    _search.bezeled = NO;
    _search.drawsBackground = NO;
    _search.focusRingType = NSFocusRingTypeNone;
    _search.usesSingleLineMode = YES;
    _search.lineBreakMode = NSLineBreakByClipping;
    _search.accessibilityLabel = @"Search";
    [_panel.appearance performAsCurrentDrawingAppearance:^{
        _search.textColor = [NSColor.labelColor blendedColorWithFraction:.18 ofColor:NSColor.secondaryLabelColor]
            ?: NSColor.labelColor;
        NSColor *placeholder = [NSColor.placeholderTextColor colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
        _search.placeholderAttributedString = [[NSAttributedString alloc]
            initWithString:@"Search chats, workspaces, documents, and commands…" attributes:@{
                NSFontAttributeName: _search.font,
                NSForegroundColorAttributeName: placeholder
                    ? [placeholder colorWithAlphaComponent:placeholder.alphaComponent * .93]
                    : NSColor.placeholderTextColor,
            }];
    }];
    CGFloat inputHeight = _search.intrinsicContentSize.height;
    _search.frame = NSMakeRect(57, height - (HeaderHeight + inputHeight) / 2, width - 96, inputHeight);
    _search.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
    [body addSubview:_search];

    _spinner = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(width - 34, height - 38, 14, 14)];
    _spinner.style = NSProgressIndicatorStyleSpinning;
    _spinner.controlSize = NSControlSizeSmall;
    _spinner.displayedWhenStopped = NO;
    _spinner.autoresizingMask = NSViewMinXMargin | NSViewMinYMargin;
    _spinner.accessibilityLabel = @"Searching";
    [body addSubview:_spinner];

    _status = Text(@"", 11, NSFontWeightMedium, NSColor.secondaryLabelColor);
    _status.frame = NSMakeRect(22, 17, MAX(0, width - DockWidth - 46), 15);
    _status.autoresizingMask = NSViewWidthSizable;
    _status.accessibilityRole = NSAccessibilityStaticTextRole;
    [body addSubview:_status];

    [self buildDockDark:dark];
    [self buildActionsSurfaceDark:dark];

    _panel.contentView = Surface(body, PanelRadius, SurfaceTint(dark, NO), NO);
    [self applySnapshot:request[@"snapshot"]];
    [parent addChildWindow:_panel ordered:NSWindowAbove];
    [_panel makeKeyAndOrderFront:nil];
    [_panel makeFirstResponder:_search];

    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(parentFrameChanged:)
        name:NSWindowDidResizeNotification object:parent];
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(parentFrameChanged:)
        name:NSWindowDidChangeScreenNotification object:parent];
    return _panel.visible;
}

- (NSTableView *)createTableIn:(NSScrollView *)scroll label:(NSString *)label {
    NSTableView *table = [[NSTableView alloc] initWithFrame:scroll.contentView.bounds];
    table.headerView = nil;
    table.style = NSTableViewStylePlain;
    table.backgroundColor = NSColor.clearColor;
    table.focusRingType = NSFocusRingTypeNone;
    table.intercellSpacing = NSZeroSize;
    table.floatsGroupRows = NO;
    table.columnAutoresizingStyle = NSTableViewUniformColumnAutoresizingStyle;
    NSTableColumn *column = [[NSTableColumn alloc] initWithIdentifier:@"item"];
    column.width = scroll.contentSize.width;
    column.resizingMask = NSTableColumnAutoresizingMask;
    [table addTableColumn:column];
    table.accessibilityLabel = label;
    table.dataSource = self;
    table.delegate = self;
    table.target = self;
    scroll.documentView = table;
    return table;
}

- (void)buildDockDark:(BOOL)dark {
    NSView *content = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, DockWidth, DockHeight)];
    CGFloat buttonHeight = DockHeight - 2 * DockVerticalPadding;
    _openButton = DockButton(@"Open Command", @[@"↵"], NSMakeRect(4, DockVerticalPadding, 133, buttonHeight),
        self, @selector(openSelectedResult:));
    [content addSubview:_openButton];

    _actionsButton = DockButton(@"Actions", @[@"⌘", @"K"], NSMakeRect(137, DockVerticalPadding, 103, buttonHeight),
        self, @selector(toggleActions:));
    _actionsButton.accessibilityLabel = @"Actions for selected result";
    [content addSubview:_actionsButton];

    NSColor *tint = [NSColor colorWithWhite:dark ? .18 : 1 alpha:dark ? .55 : .40];
    _dock = Surface(content, DockHeight / 2, tint, YES);
    _dock.frame = NSMakeRect(NSWidth(_body.bounds) - DockWidth - 12, 7, DockWidth, DockHeight);
    _dock.autoresizingMask = NSViewMinXMargin | NSViewMaxYMargin;
    [_body addSubview:_dock];
}

- (void)buildActionsSurfaceDark:(BOOL)dark {
    const CGFloat width = ActionsMinWidth, height = 180, radius = 17;
    NSView *content = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, width, height)];
    content.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;

    _actionHeading = Text(@"", 12, NSFontWeightSemibold, NSColor.secondaryLabelColor);
    _actionHeading.frame = NSMakeRect(17, height - 28, width - 34, 17);
    _actionHeading.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
    [content addSubview:_actionHeading];

    NSScrollView *scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(7, 7, width - 14, height - ActionHeaderHeight - 7)];
    scroll.drawsBackground = NO;
    scroll.hasVerticalScroller = YES;
    scroll.autohidesScrollers = YES;
    scroll.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    _actionTable = [self createTableIn:scroll label:@"Result actions"];
    _actionTable.action = @selector(chooseClickedRow:);
    [content addSubview:scroll];

    _actionSurface = Surface(content, radius, SurfaceTint(dark, YES), YES);
    _actionSurface.wantsLayer = YES;
    _actionSurface.autoresizingMask = NSViewMinXMargin | NSViewMaxYMargin;
    _actionSurface.hidden = YES;
    [_body addSubview:_actionSurface];
}

- (void)layoutActions {
    NSRect dock = _dock.frame;
    NSDictionary *attributes = @{ NSFontAttributeName: [NSFont systemFontOfSize:ResultTitleSize weight:NSFontWeightMedium] };
    CGFloat longestTitle = 0;
    for (NSDictionary *action in _actionRows) {
        NSString *title = action[@"title"];
        longestTitle = MAX(longestTitle, [title sizeWithAttributes:attributes].width);
    }
    CGFloat width = MAX(ActionsMinWidth, ceil(longestTitle + ActionRowPadding));
    width = MIN(width, MIN(ActionsMaxWidth, NSWidth(_body.bounds) - 24));
    CGFloat y = NSMaxY(dock) + 7;
    CGFloat height = MIN(ActionHeaderHeight + _actionRows.count * ActionRowHeight + 7, NSHeight(_body.bounds) - y - 12);
    _actionSurface.frame = NSMakeRect(NSMaxX(dock) - width, y, width, height);
}

- (void)parentFrameChanged:(NSNotification *)notification {
    NSRect frame = [self panelFrame];
    if (!NSEqualRects(_panel.frame, frame)) [_panel setFrame:frame display:YES];
    if (_actionTarget) [self layoutActions];
}

- (NSArray<NSDictionary *> *)rowsForTable:(NSTableView *)table {
    return table == _actionTable ? _actionRows : _rows;
}

- (NSDictionary *)selectedResult {
    NSInteger row = _table.selectedRow;
    return row >= 0 && row < (NSInteger)_rows.count ? _rows[row] : nil;
}

- (void)applySnapshot:(NSDictionary *)snapshot {
    if ([snapshot[@"revision"] integerValue] != _revision) return;
    NSArray *results = snapshot[@"rows"];
    if (![_rows isEqualToArray:results]) {
        NSString *selected = [self selectedResult][@"id"];
        [self setHoveredRow:nil];
        _rows = results;
        [self reloadTable:_table selecting:selected];
    }

    if (_actionTarget) {
        NSDictionary *target = [self selectedResult];
        if ([target[@"id"] isEqualToString:_actionTarget] && [target[@"actions"] count]) {
            [self displayActionsFor:target];
        } else [self leaveActions];
    }
    [self updateFooter];

    BOOL busy = [snapshot[@"busy"] boolValue];
    if (busy) [_spinner startAnimation:nil];
    else [_spinner stopAnimation:nil];
    if ([snapshot[@"searchError"] boolValue]) _status.stringValue = @"Content search unavailable. Commands still work.";
    else if (busy) _status.stringValue = @"Searching…";
    else if (!_rows.count && _query.length) _status.stringValue = @"No results";
    else _status.stringValue = @"";
}

- (void)reloadTable:(NSTableView *)table selecting:(NSString *)identifier {
    NSArray<NSDictionary *> *rows = [self rowsForTable:table];
    [table reloadData];
    NSUInteger row = NSNotFound;
    if (identifier) row = [rows indexOfObjectPassingTest:^BOOL(NSDictionary *item, NSUInteger index, BOOL *stop) {
        return [item[@"id"] isEqualToString:identifier];
    }];
    if (row == NSNotFound) row = [rows indexOfObjectPassingTest:^BOOL(NSDictionary *item, NSUInteger index, BOOL *stop) {
        return item[@"id"] != nil;
    }];
    if (row == NSNotFound) {
        [table deselectAll:nil];
        return;
    }
    [table selectRowIndexes:[NSIndexSet indexSetWithIndex:row] byExtendingSelection:NO];
    [table scrollRowToVisible:row];
}

- (void)displayActionsFor:(NSDictionary *)target {
    _actionHeading.stringValue = target[@"title"];
    NSArray *choices = target[@"actions"];
    if (![_actionRows isEqualToArray:choices]) {
        NSInteger row = _actionTable.selectedRow;
        NSString *identifier = row >= 0 && row < (NSInteger)_actionRows.count ? _actionRows[row][@"id"] : nil;
        [self setHoveredRow:nil];
        _actionRows = choices;
        [self layoutActions];
        [self reloadTable:_actionTable selecting:identifier];
    }
}

- (void)toggleActions:(id)sender {
    if (_actionTarget) {
        [self leaveActions];
        return;
    }
    NSDictionary *target = [self selectedResult];
    if (![target[@"actions"] count]) return;
    _actionTarget = target[@"id"];
    [self displayActionsFor:target];
    _actionSurface.hidden = NO;
    AnimateActionsEntrance(_actionSurface, NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion);
    [_panel makeFirstResponder:_actionTable];
    [self updateFooter];
}

- (void)leaveActions {
    _actionTarget = nil;
    [self setHoveredRow:nil];
    _actionSurface.hidden = YES;
    [_actionSurface.layer removeAnimationForKey:ActionsEntrance];
    _actionRows = nil;
    [_actionTable reloadData];
    [_panel makeFirstResponder:_search];
    [self updateFooter];
}

- (void)updateFooter {
    NSDictionary *selected = [self selectedResult];
    _openButton.enabled = selected[@"id"] != nil;
    _actionsButton.enabled = [selected[@"actions"] count] > 0;
    _actionsButton.accessibilityLabel = _actionTarget ? @"Close result actions" : @"Actions for selected result";
}

- (NSInteger)nextRowIn:(NSTableView *)table from:(NSInteger)start direction:(NSInteger)step {
    NSArray<NSDictionary *> *rows = [self rowsForTable:table];
    for (NSInteger row = start + step; row >= 0 && row < (NSInteger)rows.count; row += step) {
        if (rows[row][@"id"]) return row;
    }
    return -1;
}

- (NSInteger)numberOfRowsInTableView:(NSTableView *)table { return [self rowsForTable:table].count; }

- (BOOL)tableView:(NSTableView *)table isGroupRow:(NSInteger)row { return [self rowsForTable:table][row][@"heading"] != nil; }

- (BOOL)tableView:(NSTableView *)table shouldSelectRow:(NSInteger)row { return [self rowsForTable:table][row][@"id"] != nil; }

- (CGFloat)tableView:(NSTableView *)table heightOfRow:(NSInteger)row {
    if (table == _actionTable) return ActionRowHeight;
    NSDictionary *item = [self rowsForTable:table][row];
    return item[@"heading"] ? GroupRowHeight : ResultRowHeight + (item[@"detail"] ? 11 : 0);
}

- (NSTableRowView *)tableView:(NSTableView *)table rowViewForRow:(NSInteger)row {
    return [MainsCommandRow new];
}

- (NSView *)tableView:(NSTableView *)table viewForTableColumn:(NSTableColumn *)column row:(NSInteger)row {
    NSDictionary *item = [self rowsForTable:table][row];
    CGFloat padding = table == _actionTable ? 10 : 8;
    if (item[@"heading"]) {
        NSTextField *heading = Text(item[@"heading"], 11, NSFontWeightSemibold, NSColor.secondaryLabelColor);
        NSView *cell = [NSView new];
        CGFloat inset = padding + 1;
        heading.frame = NSMakeRect(inset, 4, MAX(0, column.width - 2 * inset), 15);
        heading.autoresizingMask = NSViewWidthSizable;
        [cell addSubview:heading];
        return cell;
    }

    static NSDictionary<NSString *, NSColor *> *tones;
    if (!tones) tones = @{@"blue": NSColor.systemBlueColor, @"purple": NSColor.systemPinkColor, @"amber": NSColor.systemOrangeColor};
    NSColor *tone = tones[item[@"tone"] ?: @""] ?: NSColor.secondaryLabelColor;
    NSImage *badgeImage = MenuImage(item[@"badgePng"], 24, NO);
    NSImage *customIcon = MenuImage(item[@"iconPng"], 14, YES);
    NSImage *image = badgeImage ?: customIcon ?: Symbol(item[@"symbol"] ?: @"circle", 13) ?: Symbol(@"circle", 13);
    NSImageView *icon = [NSImageView imageViewWithImage:image];
    if (!badgeImage) icon.contentTintColor = tone;
    icon.accessibilityLabel = item[@"iconLabel"];
    NSView *badge = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 24, 24)];
    badge.wantsLayer = YES;
    badge.layer.cornerRadius = 7;
    if (!badgeImage) badge.layer.backgroundColor = [tone colorWithAlphaComponent:.13].CGColor;
    badge.toolTip = item[@"iconLabel"];
    icon.frame = customIcon && !badgeImage ? NSInsetRect(badge.bounds, 5, 5) : badge.bounds;
    [badge addSubview:icon];

    NSTableCellView *cell = [NSTableCellView new];
    NSTextField *title = Text(item[@"title"], ResultTitleSize, NSFontWeightMedium, NSColor.labelColor);
    NSTextField *subtitle = Text(item[@"subtitle"], 12, NSFontWeightRegular, NSColor.secondaryLabelColor);
    NSTextField *detail = Text(item[@"detail"], 11, NSFontWeightRegular, NSColor.secondaryLabelColor);
    NSString *metadata = [[@[item[@"meta"] ?: @"", item[@"shortcut"] ?: @""] filteredArrayUsingPredicate:
        [NSPredicate predicateWithFormat:@"length > 0"]] componentsJoinedByString:@"   "];
    static NSDictionary<NSString *, NSColor *> *statusColors;
    if (!statusColors) statusColors = @{@"waiting": NSColor.systemOrangeColor, @"running": NSColor.systemBlueColor, @"failed": NSColor.systemRedColor};
    NSString *status = item[@"status"] ?: @"";
    NSColor *metaColor = statusColors[status] ?: NSColor.secondaryLabelColor;
    NSTextField *meta = Text(metadata, 11, NSFontWeightRegular, metaColor);
    NSStackView *headline = [NSStackView stackViewWithViews:subtitle.stringValue.length ? @[title, subtitle] : @[title]];
    headline.spacing = 8;
    [subtitle setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [subtitle setContentCompressionResistancePriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
    NSStackView *labels = [NSStackView stackViewWithViews:detail.stringValue.length ? @[headline, detail] : @[headline]];
    labels.orientation = NSUserInterfaceLayoutOrientationVertical;
    labels.alignment = NSLayoutAttributeLeading;
    labels.spacing = 1;
    NSMutableArray<NSView *> *parts = [NSMutableArray arrayWithArray:@[badge, labels]];
    NSString *markSymbol = @{@"waiting": @"circle.fill", @"running": @"circle"}[status];
    NSImageView *mark = markSymbol ? [NSImageView imageViewWithImage:Symbol(markSymbol, 6)] : nil;
    if (mark) {
        mark.contentTintColor = metaColor;
        [mark setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
        [parts addObject:mark];
    }
    if (metadata.length) [parts addObject:meta];
    NSStackView *line = [NSStackView stackViewWithViews:parts];
    line.alignment = NSLayoutAttributeCenterY;
    line.spacing = 10;
    if (mark) [line setCustomSpacing:5 afterView:mark];
    line.translatesAutoresizingMaskIntoConstraints = NO;
    [meta setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [meta setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    [cell addSubview:line];
    [NSLayoutConstraint activateConstraints:@[
        [line.leadingAnchor constraintEqualToAnchor:cell.leadingAnchor constant:padding],
        [line.trailingAnchor constraintEqualToAnchor:cell.trailingAnchor constant:-padding],
        [line.centerYAnchor constraintEqualToAnchor:cell.centerYAnchor],
        [badge.widthAnchor constraintEqualToConstant:24],
        [badge.heightAnchor constraintEqualToConstant:24],
        [headline.widthAnchor constraintEqualToAnchor:labels.widthAnchor],
    ]];
    if (metadata.length) [meta.widthAnchor constraintLessThanOrEqualToConstant:124].active = YES;
    if (detail.stringValue.length) [detail.widthAnchor constraintLessThanOrEqualToAnchor:labels.widthAnchor].active = YES;
    cell.textField = title;
    cell.imageView = icon;
    return cell;
}

- (void)tableViewSelectionDidChange:(NSNotification *)notification {
    if (notification.object == _table) [self updateFooter];
}

- (void)setHoveredRow:(MainsCommandRow *)row {
    if (_hoveredRow == row) return;
    _hoveredRow.hovered = NO;
    _hoveredRow = row;
    _hoveredRow.hovered = YES;
}

- (void)installPointerTracking {
    _pointerTrackingArea = [[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingInVisibleRect | NSTrackingMouseEnteredAndExited | NSTrackingActiveInKeyWindow
        owner:self userInfo:nil];
    [_body addTrackingArea:_pointerTrackingArea];
}

- (void)removePointerTracking {
    if (_pointerTrackingArea) [_body removeTrackingArea:_pointerTrackingArea];
    _pointerTrackingArea = nil;
    [self clearPointerHighlights];
}

- (void)mouseEntered:(NSEvent *)event { [self highlightRowAtPoint:event.locationInWindow]; }

- (void)clearPointerHighlights {
    [self setHoveredRow:nil];
    _openButton.hovered = NO;
    _actionsButton.hovered = NO;
}

- (void)mouseExited:(NSEvent *)event { [self clearPointerHighlights]; }

- (void)highlightRowAtPoint:(NSPoint)windowPoint {
    _openButton.hovered = _openButton.enabled &&
        NSPointInRect([_openButton convertPoint:windowPoint fromView:nil], _openButton.bounds);
    _actionsButton.hovered = _actionsButton.enabled &&
        NSPointInRect([_actionsButton convertPoint:windowPoint fromView:nil], _actionsButton.bounds);

    NSPoint panelPoint = [_body convertPoint:windowPoint fromView:nil];
    BOOL overActions = _actionTarget && NSPointInRect(panelPoint, _actionSurface.frame);
    NSTableView *table = overActions ? _actionTable : _table;
    NSScrollView *scroll = table.enclosingScrollView;
    NSRect viewport = scroll.bounds;
    if (!overActions) {
        viewport.origin.y += scroll.isFlipped ? HeaderHeight : FooterHeight;
        viewport.size.height -= HeaderHeight + FooterHeight;
    }
    NSPoint point = [scroll convertPoint:windowPoint fromView:nil];
    MainsCommandRow *hovered = nil;
    if (NSPointInRect(point, viewport)) {
        NSInteger row = [table rowAtPoint:[table convertPoint:windowPoint fromView:nil]];
        if (row >= 0 && [self rowsForTable:table][row][@"id"]) {
            hovered = (MainsCommandRow *)[table rowViewAtRow:row makeIfNecessary:NO];
        }
    }
    [self setHoveredRow:hovered];
}

- (BOOL)handleEvent:(NSEvent *)event {
    if (event.type == NSEventTypeKeyDown) return [self handleKey:event];
    if (event.type == NSEventTypeMouseMoved) [self highlightRowAtPoint:event.locationInWindow];
    if (event.type == NSEventTypeScrollWheel) [self setHoveredRow:nil];
    if (_actionTarget && event.type == NSEventTypeLeftMouseDown) {
        NSPoint point = [_body convertPoint:event.locationInWindow fromView:nil];
        if (!NSPointInRect(point, _actionSurface.frame) && !NSPointInRect(point, _dock.frame)) [self leaveActions];
    }
    return NO;
}

- (void)chooseClickedRow:(NSTableView *)sender { [self chooseRow:sender.clickedRow inTable:sender]; }

- (void)openSelectedResult:(id)sender { [self chooseRow:_table.selectedRow inTable:_table]; }

- (void)chooseSelectedAction {
    [self chooseRow:_actionTable.selectedRow inTable:_actionTable];
}

- (void)chooseRow:(NSInteger)row inTable:(NSTableView *)table {
    NSArray<NSDictionary *> *rows = [self rowsForTable:table];
    if (row < 0 || row >= (NSInteger)rows.count) return;
    NSDictionary *item = rows[row];
    NSString *choice = item[@"id"];
    if (!choice) return;
    if (table == _table) {
        [self finishWithChoice:choice restoreFocus:YES notify:YES];
        return;
    }
    if (![[self selectedResult][@"id"] isEqualToString:_actionTarget]) return;
    BOOL dismiss = [item[@"dismiss"] boolValue];
    NSDictionary *event = @{
        @"kind": @"action", @"id": _actionTarget, @"actionId": choice, @"revision": @(_revision), @"dismiss": @(dismiss),
    };
    if (dismiss) [self finishWithEvent:event restoreFocus:YES];
    else {
        [self leaveActions];
        [self emit:event];
    }
}

- (void)cancel:(id)sender {
    if (_actionTarget) [self leaveActions];
    else [self finishWithChoice:nil restoreFocus:YES notify:YES];
}

- (void)controlTextDidChange:(NSNotification *)notification {
    if ([(NSTextView *)_search.currentEditor hasMarkedText] || [_query isEqualToString:_search.stringValue]) return;
    _query = _search.stringValue;
    _revision++;
    // A result from the previous query must never receive this query's Return.
    [self applySnapshot:@{@"revision": @(_revision), @"rows": @[], @"busy": @YES}];
    NSUInteger limit = MIN(_query.length, 512);
    if (limit < _query.length && CFStringIsSurrogateHighCharacter([_query characterAtIndex:limit - 1])) limit--;
    NSString *text = [_query substringToIndex:limit];
    [self emit:@{@"kind": @"query", @"text": text, @"revision": @(_revision)}];
}

- (BOOL)control:(NSControl *)control textView:(NSTextView *)editor doCommandBySelector:(SEL)command {
    if (editor.hasMarkedText) return NO;
    if (command == @selector(insertNewline:)) {
        [self openSelectedResult:nil];
    } else if (command == @selector(moveDown:) || command == @selector(moveUp:)) {
        [self moveSelection:command == @selector(moveDown:) ? 1 : -1 inTable:_table];
    } else return NO;
    return YES;
}

- (void)moveSelection:(NSInteger)step inTable:(NSTableView *)table {
    NSInteger row = [self nextRowIn:table from:table.selectedRow direction:step];
    if (row < 0) {
        NSInteger end = step > 0 ? -1 : (NSInteger)[self rowsForTable:table].count;
        row = [self nextRowIn:table from:end direction:step];
    }
    if (row >= 0) {
        [table selectRowIndexes:[NSIndexSet indexSetWithIndex:row] byExtendingSelection:NO];
        [table scrollRowToVisible:row];
    }
}

- (BOOL)handleKey:(NSEvent *)event {
    if ([(NSTextView *)_search.currentEditor hasMarkedText]) return NO;
    if (event.keyCode == 53) { [self cancel:nil]; return YES; }
    NSEventModifierFlags modifiers = event.modifierFlags &
        (NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagShift);
    if (event.keyCode == 40 && modifiers == NSEventModifierFlagCommand) {
        if (!event.isARepeat) [self toggleActions:nil];
        return YES;
    }
    if (_actionTarget && !modifiers) {
        if (event.keyCode == 36 || event.keyCode == 76) { [self chooseSelectedAction]; return YES; }
        if (event.keyCode == 125 || event.keyCode == 126) {
            [self moveSelection:event.keyCode == 125 ? 1 : -1 inTable:_actionTable];
            return YES;
        }
    }
    if (!_shortcut) return NO;
    // Match Chromium's physical key codes, including when the keyboard is not US.
    static NSDictionary<NSNumber *, NSString *> *keys;
    if (!keys) keys = @{
        @0:@"A", @1:@"S", @2:@"D", @3:@"F", @4:@"H", @5:@"G", @6:@"Z", @7:@"X", @8:@"C", @9:@"V",
        @11:@"B", @12:@"Q", @13:@"W", @14:@"E", @15:@"R", @16:@"Y", @17:@"T", @18:@"1", @19:@"2", @20:@"3",
        @21:@"4", @22:@"6", @23:@"5", @24:@"Equal", @25:@"9", @26:@"7", @27:@"Minus", @28:@"8", @29:@"0",
        @30:@"BracketRight", @31:@"O", @32:@"U", @33:@"BracketLeft", @34:@"I", @35:@"P", @36:@"Enter",
        @37:@"L", @38:@"J", @39:@"Quote", @40:@"K", @41:@"Semicolon", @42:@"Backslash", @43:@"Comma",
        @44:@"Slash", @45:@"N", @46:@"M", @47:@"Period", @48:@"Tab", @49:@"Space", @50:@"Backquote", @51:@"Backspace",
        @64:@"F17", @79:@"F18", @80:@"F19", @90:@"F20", @96:@"F5", @97:@"F6", @98:@"F7", @99:@"F3",
        @100:@"F8", @101:@"F9", @103:@"F11", @105:@"F13", @106:@"F16", @107:@"F14", @109:@"F10", @111:@"F12",
        @113:@"F15", @115:@"Home", @116:@"PageUp", @117:@"Delete", @118:@"F4", @119:@"End", @120:@"F2",
        @121:@"PageDown", @122:@"F1", @123:@"ArrowLeft", @124:@"ArrowRight", @125:@"ArrowDown", @126:@"ArrowUp",
    };
    NSString *key = keys[@(event.keyCode)];
    if (!key) return NO;
    NSMutableArray *parts = [NSMutableArray array];
    NSEventModifierFlags flags = event.modifierFlags;
    if (flags & NSEventModifierFlagCommand) [parts addObject:@"Command"];
    if (flags & NSEventModifierFlagControl) [parts addObject:@"Control"];
    if (flags & NSEventModifierFlagOption) [parts addObject:@"Option"];
    if ((flags & NSEventModifierFlagShift) && ![key isEqualToString:@"Equal"]) [parts addObject:@"Shift"];
    [parts addObject:key];
    if (![[parts componentsJoinedByString:@"+"] isEqualToString:_shortcut]) return NO;
    if (!event.isARepeat) [self finishWithChoice:nil restoreFocus:YES notify:YES];
    return YES;
}

- (void)windowDidResignKey:(NSNotification *)notification {
    [self finishWithChoice:nil restoreFocus:NO notify:YES];
}

- (void)emit:(NSDictionary *)event {
    if (!_callback) return;
    NSData *json = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil];
    if (!json) return;
    void *data = (__bridge_retained void *)json;
    if (napi_call_threadsafe_function(_callback, data, napi_tsfn_nonblocking) != napi_ok) {
        CFRelease(data);
    }
}

- (void)finishWithChoice:(NSString *)choice restoreFocus:(BOOL)restore notify:(BOOL)notify {
    NSDictionary *event = nil;
    if (notify) event = choice ? @{@"kind": @"select", @"id": choice, @"revision": @(_revision)} : @{@"kind": @"closed"};
    [self finishWithEvent:event restoreFocus:restore];
}

- (void)finishWithEvent:(NSDictionary *)event restoreFocus:(BOOL)restore {
    if (!_callback) return;
    NSWindow *parent = _parent;
    BOOL restoreKey = restore && _panel.isKeyWindow && NSApp.active && parent.visible;
    [self removePointerTracking];
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    _panel.delegate = nil;
    _panel.handleEvent = nil;
    [parent removeChildWindow:_panel];
    [_panel close];
    if (restoreKey) {
        [parent makeKeyWindow];
        if (_previousResponder) [parent makeFirstResponder:_previousResponder];
    }
    if (event) [self emit:event];
    napi_release_threadsafe_function(_callback, napi_tsfn_release);
    _callback = NULL;
    _panel = nil;
    if (activeMenu == self) activeMenu = nil;
}
@end

static void DeliverEvent(napi_env env, napi_value callback, void *context, void *data) {
    NSData *payload = (__bridge_transfer NSData *)data;
    if (!env || !callback) return;
    napi_value value, receiver;
    napi_create_string_utf8(env, payload.bytes, payload.length, &value);
    napi_get_undefined(env, &receiver);
    napi_call_function(env, receiver, callback, 1, &value, NULL);
}

static NSDictionary *ReadObject(napi_env env, napi_value value) {
    void *bytes = NULL;
    size_t length = 0;
    if (napi_get_buffer_info(env, value, &bytes, &length) != napi_ok) return nil;
    id json = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:bytes length:length] options:0 error:nil];
    return [json isKindOfClass:NSDictionary.class] ? json : nil;
}

static napi_value Result(napi_env env, BOOL shown) {
    napi_value result;
    napi_get_boolean(env, shown, &result);
    return result;
}

static napi_value ShowCommandMenu(napi_env env, napi_callback_info info) {
    size_t argc = 3, handleSize = 0;
    napi_value args[3], name;
    void *handle = NULL;
    napi_get_cb_info(env, info, &argc, args, NULL, NULL);
    if (argc != 3 || !NSThread.isMainThread ||
        napi_get_buffer_info(env, args[0], &handle, &handleSize) != napi_ok || handleSize != sizeof(NSView *)) {
        return Result(env, NO);
    }
    NSView *host = (__bridge NSView *)*(void **)handle;
    NSDictionary *request = ReadObject(env, args[1]);
    if (!host.window.visible || !NSApp.active || !request) return Result(env, NO);
    [activeMenu finishWithChoice:nil restoreFocus:NO notify:NO];

    napi_create_string_utf8(env, "Mains search panel", NAPI_AUTO_LENGTH, &name);
    napi_threadsafe_function callback;
    if (napi_create_threadsafe_function(env, args[2], NULL, name, 0, 1,
        NULL, NULL, NULL, DeliverEvent, &callback) != napi_ok) return Result(env, NO);
    MainsCommandMenu *menu = [MainsCommandMenu new];
    menu.callback = callback;
    activeMenu = menu;
    BOOL shown = [menu showForWindow:host.window request:request];
    if (!shown) [menu finishWithChoice:nil restoreFocus:NO notify:NO];
    return Result(env, shown);
}

static napi_value UpdateCommandMenu(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value payload;
    napi_get_cb_info(env, info, &argc, &payload, NULL, NULL);
    NSDictionary *snapshot = argc == 1 ? ReadObject(env, payload) : nil;
    if (!snapshot || !NSThread.isMainThread || !activeMenu) return Result(env, NO);
    [activeMenu applySnapshot:snapshot];
    return Result(env, YES);
}

static napi_value CloseCommandMenu(napi_env env, napi_callback_info info) {
    [activeMenu finishWithChoice:nil restoreFocus:YES notify:NO];
    return NULL;
}

void RegisterCommandMenu(napi_env env, napi_value exports) {
    napi_property_descriptor methods[] = {
        {"showCommandMenu", NULL, ShowCommandMenu, NULL, NULL, NULL, napi_default, NULL},
        {"updateCommandMenu", NULL, UpdateCommandMenu, NULL, NULL, NULL, napi_default, NULL},
        {"closeCommandMenu", NULL, CloseCommandMenu, NULL, NULL, NULL, napi_default, NULL},
    };
    napi_define_properties(env, exports, sizeof methods / sizeof *methods, methods);
}
