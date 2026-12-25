// AppKit owns this transient surface so it can float over a live WebContentsView.
// The native surface receives display data and returns an index. Routing stays in React.
#import "shortcut.h"
#import <QuartzCore/QuartzCore.h>
#include <node_api.h>

static const CGFloat RowHeight = 41;
static const CGFloat ListInset = 10;
static const NSRect RowIconFrame = {{6, 7}, {27, 27}};
static const CGFloat RowTitleX = 40;

static NSImage *Symbol(NSString *name, CGFloat size) {
    NSImage *image = [NSImage imageWithSystemSymbolName:name accessibilityDescription:nil];
    return [image imageWithSymbolConfiguration:
        [NSImageSymbolConfiguration configurationWithPointSize:size weight:NSFontWeightMedium]];
}

static NSImage *MenuImage(NSString *encoded, CGFloat size, BOOL monochrome) {
    if (!encoded.length) return nil;
    NSData *data = [[NSData alloc] initWithBase64EncodedString:encoded options:0];
    NSImage *image = data ? [[NSImage alloc] initWithData:data] : nil;
    image.size = NSMakeSize(size, size);
    image.template = monochrome;
    return image;
}

static NSTextField *Label(NSString *text, CGFloat size, NSFontWeight weight, NSColor *color) {
    NSTextField *label = [NSTextField labelWithString:text];
    label.font = [NSFont systemFontOfSize:size weight:weight];
    label.textColor = color;
    label.lineBreakMode = NSLineBreakByTruncatingTail;
    label.maximumNumberOfLines = 1;
    return label;
}

@interface MainsNewWorkspaceCell : NSTableCellView
@property(nonatomic) NSButton *chatsButton;
@property(nonatomic) BOOL keyboardSelected;
@end

@implementation MainsNewWorkspaceCell {
    NSTrackingArea *_tracking;
    BOOL _hovered;
}

- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (_tracking) [self removeTrackingArea:_tracking];
    _tracking = [[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingMouseEnteredAndExited | NSTrackingActiveInActiveApp | NSTrackingInVisibleRect
        owner:self userInfo:nil];
    [self addTrackingArea:_tracking];
    NSWindow *window = self.window;
    _hovered = window && NSPointInRect([self convertPoint:window.mouseLocationOutsideOfEventStream fromView:nil], self.visibleRect);
    [self updateChatsVisibility];
}

- (void)setKeyboardSelected:(BOOL)selected {
    _keyboardSelected = selected;
    [self updateChatsVisibility];
}

- (void)mouseEntered:(NSEvent *)event {
    _hovered = YES;
    [self updateChatsVisibility];
}

- (void)mouseExited:(NSEvent *)event {
    _hovered = NO;
    [self updateChatsVisibility];
}

- (void)updateChatsVisibility { _chatsButton.hidden = !_hovered && !_keyboardSelected; }

@end

@interface MainsNewMenu : NSViewController <NSPopoverDelegate, NSTextFieldDelegate, NSTableViewDataSource, NSTableViewDelegate>
@property(nonatomic) NSPopover *popover;
@property(nonatomic) NSArray<NSDictionary *> *items;
@property(nonatomic) NSArray<NSNumber *> *indices;
@property(nonatomic) NSArray<NSNumber *> *recents;
@property(nonatomic) NSNumber *currentWorkspace;
@property(nonatomic) NSNumber *chatWorkspace;
@property(nonatomic) NSDictionary<NSString *, NSString *> *icons;
@property(nonatomic) NSTextField *empty;
@property(nonatomic) NSTextField *search;
@property(nonatomic) NSTableView *table;
@property(nonatomic, weak) MainsNewWorkspaceCell *selectedWorkspaceCell;
@property(nonatomic) NSTextField *heading;
@property(nonatomic) NSButton *back;
@property(nonatomic) NSView *list;
@property(nonatomic, weak) CALayer *outgoing;
@property(nonatomic) NSArray<MainsNewShortcut *> *shortcuts;
@property(nonatomic) NSString *category;
@property(nonatomic) NSInteger choice;
@property(nonatomic) napi_threadsafe_function reply;
@end

static MainsNewMenu *currentMenu;

@implementation MainsNewMenu

- (void)loadView {
    NSSet *available = [NSSet setWithArray:[_items valueForKey:@"kind"]];
    BOOL hasTerminal = [available containsObject:@"terminal"];
    BOOL hasChat = [available containsObject:@"workspace"];
    NSArray *titles = @[@"Mates", @"Playbook", @"Atlas page", @"Browser", @"Terminal", @"New chat"];
    NSArray *symbols = @[@"person.2", @"play.rectangle", @"globe", @"safari", @"terminal", @"bubble.left"];
    NSArray *kinds = @[@"mate", @"playbook", @"page", @"browser", @"terminal", @"chat"];
    BOOL hasMates = [available containsObject:@"mate"];
    NSArray *visible = hasTerminal ? [kinds subarrayWithRange:NSMakeRange(0, 5)] :
        hasMates && [available containsObject:@"page"] ? [kinds subarrayWithRange:NSMakeRange(0, 4)] :
        hasMates ? @[@"mate", @"browser"] :
        ([available containsObject:@"page"] ? @[@"page", @"browser"] : @[@"playbook", @"browser"]);
    if (hasChat) visible = [@[@"chat"] arrayByAddingObjectsFromArray:visible];

    const NSUInteger columns = 4;
    const CGFloat shortcutStride = 96;
    const CGFloat rowStride = 72;
    NSUInteger additionalRows = (visible.count - 1) / columns;
    CGFloat width = 24 + columns * shortcutStride;
    CGFloat height = 340 + additionalRows * rowStride;
    NSView *body = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, width, height)];
    self.view = body;
    NSView *input = [[NSView alloc] initWithFrame:NSMakeRect(10, height - 46, width - 20, 36)];
    _search = [NSTextField new];
    _search.font = [NSFont systemFontOfSize:13 weight:NSFontWeightRegular];
    _search.delegate = self;
    _search.accessibilityLabel = @"Search";
    _search.focusRingType = NSFocusRingTypeNone;
    _search.bezeled = NO;
    _search.drawsBackground = NO;
    _search.alignment = NSTextAlignmentLeft;
    CGFloat searchHeight = _search.intrinsicContentSize.height;
    _search.frame = NSMakeRect(13, NSMidY(input.bounds) - searchHeight / 2, NSWidth(input.bounds) - 26, searchHeight);
    [input addSubview:_search];
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 260000
    if (@available(macOS 26.0, *)) {
        NSGlassEffectView *surface = [[NSGlassEffectView alloc] initWithFrame:body.frame];
        surface.cornerRadius = 24;
        surface.contentView = body;
        self.view = surface;
        NSGlassEffectView *glass = [[NSGlassEffectView alloc] initWithFrame:input.frame];
        glass.cornerRadius = 18;
        glass.contentView = input;
        [body addSubview:glass];
    } else
#endif
    {
        [body addSubview:input];
    }

    NSMutableArray *shortcuts = [NSMutableArray array];
    CGFloat start = (width - MIN(visible.count, columns) * shortcutStride) / 2 + 2;
    for (NSString *kind in visible) {
        NSUInteger i = [kinds indexOfObject:kind];
        NSUInteger column = shortcuts.count % columns;
        NSUInteger row = shortcuts.count / columns;
        NSRect frame = NSMakeRect(start + shortcutStride * column, height - 123 - rowStride * row, shortcutStride - 4, 68);
        MainsNewShortcut *button = [[MainsNewShortcut alloc] initWithFrame:frame];
        button.title = titles[i];
        button.target = self;
        button.action = @selector(chooseKind:);
        button.identifier = kind;
        button.accessibilityLabel = titles[i];
        button.bordered = NO;
        button.bezelStyle = NSBezelStyleRegularSquare;
        button.contentTintColor = NSColor.labelColor;
        button.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
        button.imagePosition = NSImageAbove;
        button.imageScaling = NSImageScaleNone;
        button.enabled = [available containsObject:kind];
        [button installIcon:MenuImage(_icons[kind], 32, YES) fallback:Symbol(symbols[i], 26)];
        [shortcuts addObject:button];
        [body addSubview:button];
    }
    _shortcuts = shortcuts;

    CGFloat resultsTop = height - 133 - additionalRows * rowStride;
    NSBox *rule = [[NSBox alloc] initWithFrame:NSMakeRect(0, resultsTop, width, 1)];
    rule.boxType = NSBoxSeparator;
    [body addSubview:rule];
    NSView *viewport = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, width, NSMinY(rule.frame))];
    viewport.wantsLayer = YES;
    viewport.layer.masksToBounds = YES;
    [body addSubview:viewport];
    _list = [[NSView alloc] initWithFrame:viewport.bounds];
    _list.wantsLayer = YES;
    [viewport addSubview:_list];
    _back = [NSButton buttonWithImage:Symbol(@"chevron.left", 12) target:self action:@selector(reset:)];
    _back.accessibilityLabel = @"Back";
    _back.bordered = NO;
    _back.bezelStyle = NSBezelStyleRegularSquare;
    // The SF chevron has an extra point of trailing space in a borderless button.
    _back.frame = NSMakeRect(ListInset + NSMinX(RowIconFrame) + 1, resultsTop - 33, NSWidth(RowIconFrame), 26);
    [_list addSubview:_back];
    _heading = Label(@"", 13, NSFontWeightSemibold, NSColor.secondaryLabelColor);
    [_list addSubview:_heading];

    NSScrollView *scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(ListInset, 9, width - 2 * ListInset, RowHeight * 4)];
    scroll.drawsBackground = NO;
    scroll.hasVerticalScroller = YES;
    scroll.autohidesScrollers = YES;
    _table = [[NSTableView alloc] initWithFrame:scroll.bounds];
    _table.headerView = nil;
    _table.backgroundColor = NSColor.clearColor;
    _table.style = NSTableViewStylePlain;
    _table.rowHeight = RowHeight;
    _table.intercellSpacing = NSZeroSize;
    _table.focusRingType = NSFocusRingTypeNone;
    NSTableColumn *column = [[NSTableColumn alloc] initWithIdentifier:@"result"];
    column.width = scroll.contentSize.width;
    [_table addTableColumn:column];
    _table.columnAutoresizingStyle = NSTableViewUniformColumnAutoresizingStyle;
    _table.delegate = self;
    _table.dataSource = self;
    _table.target = self;
    _table.action = @selector(chooseRow:);
    scroll.documentView = _table;
    [_list addSubview:scroll];
    _empty = Label(@"No recent items", 13, NSFontWeightRegular, NSColor.secondaryLabelColor);
    _empty.frame = NSMakeRect(20, 141, width - 40, 20);
    [_list addSubview:_empty];
    [self showCategory:nil];
}

- (void)viewDidAppear {
    [super viewDidAppear];
    [self.view.window makeFirstResponder:_search];
}

- (void)filter {
    NSString *query = [_search.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    BOOL recent = !_category && !query.length;
    BOOL workspaces = [_category isEqual:@"workspace"];
    BOOL chats = [_category isEqual:@"chat"];
    if (recent) {
        _indices = _recents;
    } else {
        NSMutableArray *indices = [NSMutableArray array];
        for (NSUInteger i = 0; i < _items.count; i++) {
            NSDictionary *item = _items[i];
            if (_category && ![item[@"kind"] isEqual:_category]) continue;
            if (!_category && [item[@"kind"] isEqual:@"workspace"]) continue;
            if ([item[@"kind"] isEqual:@"chat"] &&
                (chats ? ![item[@"workspaceIndex"] isEqual:_chatWorkspace]
                       : [item[@"create"] boolValue] || ![item[@"workspaceIndex"] isEqual:_currentWorkspace])) continue;
            if (query.length && ![item[@"title"] localizedStandardContainsString:query] &&
                ![item[@"branch"] localizedStandardContainsString:query]) continue;
            [indices addObject:@(i)];
        }
        _indices = indices;
    }
    _empty.hidden = _indices.count || !(recent || workspaces || chats);
    _empty.stringValue = workspaces ? @"No matching workspaces" : chats ? @"No matching chats" : @"No recent items";
    _back.hidden = !_category;
    NSDictionary *headings = @{@"mate": @"Mates", @"page": @"Atlas pages", @"playbook": @"Playbooks"};
    if (workspaces) _heading.stringValue = @"New chat in";
    else if (chats) _heading.stringValue = [@"Chats in " stringByAppendingString:_items[_chatWorkspace.unsignedIntegerValue][@"title"]];
    else _heading.stringValue = recent ? @"Recents" : !_indices.count ? @"No matches"
        : query.length ? @"Search results" : headings[_category];
    CGFloat x = _category ? ListInset + RowTitleX : 20;
    CGFloat height = _heading.intrinsicContentSize.height;
    _heading.frame = NSMakeRect(x, NSMidY(_back.frame) - height / 2, NSWidth(_list.bounds) - x - 20, height);
    [_table deselectAll:nil];
    [_table reloadData];
    if (_indices.count) [_table scrollRowToVisible:0];
}

- (NSInteger)numberOfRowsInTableView:(NSTableView *)table { return _indices.count; }

- (NSView *)tableView:(NSTableView *)table viewForTableColumn:(NSTableColumn *)column row:(NSInteger)row {
    NSInteger index = _indices[row].integerValue;
    NSDictionary *item = _items[index];
    NSString *kind = item[@"kind"];
    NSDictionary *symbols = @{@"mate": @"person.2", @"playbook": @"play.rectangle", @"page": @"globe", @"browser": @"safari", @"terminal": @"terminal", @"chat": @"bubble.left", @"workspace": @"folder"};
    NSDictionary *labels = @{@"mate": @"Mate", @"playbook": @"Playbook", @"page": @"Atlas page", @"browser": @"Browser", @"terminal": @"Terminal", @"chat": @"Chat"};
    BOOL create = [item[@"create"] boolValue];
    BOOL workspace = [kind isEqual:@"workspace"];
    NSRect frame = NSMakeRect(0, 0, column.width, table.rowHeight);
    NSTableCellView *cell = workspace ? [[MainsNewWorkspaceCell alloc] initWithFrame:frame]
        : [[NSTableCellView alloc] initWithFrame:frame];
    NSImage *customIcon = [kind isEqual:@"page"] ? MenuImage(item[@"icon"], 19, NO) : MenuImage(item[@"avatar"], 26, NO);
    NSImage *image = create ? Symbol(@"plus", 16) : customIcon ?: MenuImage(_icons[kind], 19, YES) ?: Symbol(symbols[kind], 16);
    NSImageView *icon = [NSImageView imageViewWithImage:image];
    if (!customIcon) icon.contentTintColor = NSColor.secondaryLabelColor;
    icon.frame = RowIconFrame;
    [cell addSubview:icon];
    cell.imageView = icon;
    NSTextField *title = Label(item[@"title"], 14, NSFontWeightMedium, NSColor.labelColor);
    BOOL showKind = !create && !_category;
    NSString *branch = item[@"branch"];
    CGFloat reserved = workspace ? 66 : showKind ? 92 : 12;
    CGFloat titleY = branch.length ? 18 : 10;
    title.frame = NSMakeRect(RowTitleX, titleY, column.width - RowTitleX - reserved, 20);
    [cell addSubview:title];
    cell.textField = title;
    if (workspace) {
        if (branch.length) {
            NSTextField *detail = Label(branch, 11, NSFontWeightRegular, NSColor.secondaryLabelColor);
            detail.frame = NSMakeRect(RowTitleX, 4, column.width - RowTitleX - reserved, 14);
            cell.toolTip = branch;
            [cell addSubview:detail];
        }
        NSButton *chats = [NSButton buttonWithTitle:@"Chats" target:self action:@selector(showWorkspaceChats:)];
        chats.tag = index;
        chats.accessibilityLabel = [@"Chats in " stringByAppendingString:item[@"title"]];
        chats.bezelStyle = NSBezelStyleRoundRect;
        chats.frame = NSMakeRect(column.width - 62, (table.rowHeight - 24) / 2, 54, 24);
        MainsNewWorkspaceCell *workspaceCell = (MainsNewWorkspaceCell *)cell;
        workspaceCell.chatsButton = chats;
        workspaceCell.keyboardSelected = row == table.selectedRow;
        if (workspaceCell.keyboardSelected) _selectedWorkspaceCell = workspaceCell;
        [cell addSubview:chats];
    } else if (showKind) {
        NSTextField *detail = Label(labels[kind], 12, NSFontWeightRegular, NSColor.secondaryLabelColor);
        detail.alignment = NSTextAlignmentRight;
        detail.frame = NSMakeRect(column.width - 91, 10, 80, 19);
        [cell addSubview:detail];
    }
    return cell;
}

- (void)tableViewSelectionDidChange:(NSNotification *)notification {
    _selectedWorkspaceCell.keyboardSelected = NO;
    _selectedWorkspaceCell = nil;
    if ([_category isEqual:@"workspace"] && _table.selectedRow >= 0) {
        _selectedWorkspaceCell = [_table viewAtColumn:0 row:_table.selectedRow makeIfNecessary:NO];
        _selectedWorkspaceCell.keyboardSelected = YES;
    }
}

- (void)chooseKind:(NSButton *)sender {
    NSString *kind = [sender.identifier isEqual:@"chat"] ? @"workspace" : sender.identifier;
    if ([kind isEqual:_category]) { [self reset:nil]; return; }
    if ([kind isEqual:@"browser"] || [kind isEqual:@"terminal"]) {
        _choice = [_items indexOfObjectPassingTest:^BOOL(NSDictionary *item, NSUInteger index, BOOL *stop) {
            return [item[@"kind"] isEqual:kind] && [item[@"create"] boolValue];
        }];
        [_popover close];
        return;
    }
    [self showCategory:kind];
}

- (void)showWorkspaceChats:(NSButton *)sender { [self openWorkspaceChats:sender.tag]; }

- (void)openWorkspaceChats:(NSInteger)index {
    _chatWorkspace = @(index);
    [self showCategory:@"chat"];
}

- (void)showCategory:(NSString *)kind {
    // Freeze only the outgoing rows. The live table can receive a new search,
    // another category click or a keyboard selection immediately.
    BOOL slide = ![_category isEqual:kind] && (_category || kind)
        && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    NSBitmapImageRep *previous = slide ? [_list bitmapImageRepForCachingDisplayInRect:_list.bounds] : nil;
    if (previous) [_list cacheDisplayInRect:_list.bounds toBitmapImageRep:previous];

    _category = kind;
    for (MainsNewShortcut *button in _shortcuts) {
        BOOL chosen = [button.identifier isEqual:kind] || ([kind isEqual:@"workspace"] && [button.identifier isEqual:@"chat"]);
        [button setChosen:chosen];
    }
    NSDictionary *prompts = @{@"chat": @"Search chats", @"mate": @"Search mates", @"playbook": @"Search playbooks", @"page": @"Search Atlas pages", @"workspace": @"Search workspaces"};
    NSArray *shortcuts = [_shortcuts valueForKey:@"identifier"];
    _search.placeholderString = kind ? prompts[kind] :
        ([shortcuts containsObject:@"chat"] ? @"Search chats and other items" :
         [shortcuts containsObject:@"terminal"] ? @"Search mates, playbooks, pages, sites and terminals" :
         _shortcuts.count > 2 ? @"Search mates, playbooks, pages and sites" :
         [_shortcuts.firstObject.identifier isEqual:@"mate"] ? @"Search mates and sites" :
         [_shortcuts.firstObject.identifier isEqual:@"page"] ? @"Search Atlas pages and sites" : @"Search playbooks and sites");
    _search.stringValue = @"";
    [self filter];
    [_list layoutSubtreeIfNeeded];
    [self.view.window makeFirstResponder:_search];
    if (previous) [self slideFrom:previous forward:kind != nil];
}

- (void)slideFrom:(NSBitmapImageRep *)previous forward:(BOOL)forward {
    [_outgoing removeFromSuperlayer];
    CALayer *snapshot = [CALayer layer];
    snapshot.frame = _list.frame;
    snapshot.contents = (__bridge id)previous.CGImage;
    _outgoing = snapshot;
    CGFloat offset = forward ? NSWidth(_list.bounds) : -NSWidth(_list.bounds);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [CATransaction setCompletionBlock:^{ [snapshot removeFromSuperlayer]; }];
    [_list.superview.layer addSublayer:snapshot];
    CABasicAnimation *slide = [CABasicAnimation animationWithKeyPath:@"transform.translation.x"];
    slide.duration = .18;
    slide.timingFunction = [CAMediaTimingFunction functionWithControlPoints:.22 :.72 :.25 :1];
    slide.fromValue = @(offset);
    slide.toValue = @0;
    [_list.layer addAnimation:slide forKey:@"category"];
    slide.fromValue = @0;
    slide.toValue = @(-offset);
    snapshot.transform = CATransform3DMakeTranslation(-offset, 0, 0);
    [snapshot addAnimation:slide forKey:@"category"];
    [CATransaction commit];
}

- (void)chooseRow:(id)sender {
    NSInteger row = _table.selectedRow;
    if (row < 0 || row >= (NSInteger)_indices.count) return;
    _choice = _indices[row].integerValue;
    [_popover close];
}

- (void)reset:(id)sender {
    [self showCategory:[_category isEqual:@"chat"] ? @"workspace" : nil];
}

- (void)controlTextDidChange:(NSNotification *)notification { [self filter]; }

- (BOOL)control:(NSControl *)control textView:(NSTextView *)view doCommandBySelector:(SEL)command {
    NSInteger row = _table.selectedRow;
    if (command == @selector(cancelOperation:)) {
        if (_category || _search.stringValue.length) [self reset:nil];
        else [_popover close];
    } else if (command == @selector(insertNewline:)) {
        if (row == -1 && _indices.count) [_table selectRowIndexes:[NSIndexSet indexSetWithIndex:0] byExtendingSelection:NO];
        [self chooseRow:nil];
    } else if (command == @selector(moveRight:) && [_category isEqual:@"workspace"] && row >= 0 && row < (NSInteger)_indices.count) {
        [self openWorkspaceChats:_indices[row].integerValue];
    } else if (command == @selector(moveDown:) || command == @selector(moveUp:)) {
        if (!_indices.count) return YES;
        row = MAX(0, MIN((NSInteger)_indices.count - 1, row + (command == @selector(moveDown:) ? 1 : -1)));
        [_table selectRowIndexes:[NSIndexSet indexSetWithIndex:row] byExtendingSelection:NO];
        [_table scrollRowToVisible:row];
    } else return NO;
    return YES;
}

- (void)popoverDidClose:(NSNotification *)notification { [self finish]; }

- (void)finish {
    if (!_reply) return;
    napi_call_threadsafe_function(_reply, (void *)(intptr_t)_choice, napi_tsfn_nonblocking);
    napi_release_threadsafe_function(_reply, napi_tsfn_release);
    _reply = NULL;
    _popover.delegate = nil;
    _popover.contentViewController = nil;
    _popover = nil;
    if (currentMenu == self) currentMenu = nil;
}
@end

// AppKit callbacks run outside V8. Return to the Node event loop before resolving IPC.
static void Deliver(napi_env env, napi_value callback, void *context, void *data) {
    if (!env || !callback) return;
    napi_value result, receiver;
    napi_create_int32(env, (int32_t)(intptr_t)data, &result);
    napi_get_undefined(env, &receiver);
    napi_call_function(env, receiver, callback, 1, &result, NULL);
}

static napi_value Close(napi_env env, napi_callback_info info) {
    [currentMenu.popover close];
    return NULL;
}

static napi_value Show(napi_env env, napi_callback_info info) {
    size_t argc = 3, size = 0, length = 0;
    napi_value args[3], name;
    void *handle = NULL, *bytes = NULL;
    napi_get_cb_info(env, info, &argc, args, NULL, NULL);
    if (argc != 3 || !NSThread.isMainThread ||
        napi_get_buffer_info(env, args[0], &handle, &size) != napi_ok || size != sizeof(NSView *) ||
        napi_get_buffer_info(env, args[1], &bytes, &length) != napi_ok) {
        napi_throw_error(env, NULL, "Invalid New menu arguments");
        return NULL;
    }
    NSView *host = (__bridge NSView *)*(void **)handle;
    NSData *json = [NSData dataWithBytes:bytes length:length];
    NSDictionary *request = [NSJSONSerialization JSONObjectWithData:json options:0 error:nil];
    if (!host.window || !request) {
        napi_throw_error(env, NULL, "New menu requires a live window");
        return NULL;
    }
    [currentMenu.popover close];
    MainsNewMenu *menu = [MainsNewMenu new];
    menu.items = request[@"items"];
    menu.recents = request[@"recents"];
    menu.currentWorkspace = request[@"currentWorkspace"];
    menu.icons = request[@"icons"];
    menu.choice = -1;
    napi_create_string_utf8(env, "Mains New menu", NAPI_AUTO_LENGTH, &name);
    napi_threadsafe_function reply;
    if (napi_create_threadsafe_function(env, args[2], NULL, name, 1, 1, NULL, NULL, NULL, Deliver, &reply) != napi_ok) {
        napi_throw_error(env, NULL, "Cannot bind New menu callback");
        return NULL;
    }
    menu.reply = reply;
    currentMenu = menu;
    NSPopover *popover = [NSPopover new];
    menu.popover = popover;
    popover.delegate = menu;
    popover.contentViewController = menu;
    popover.behavior = NSPopoverBehaviorTransient;
    CGFloat x = [request[@"x"] doubleValue], y = [request[@"y"] doubleValue];
    NSRect anchor = NSMakeRect(x, host.isFlipped ? y : NSHeight(host.bounds) - y, 1, 1);
    [popover showRelativeToRect:anchor ofView:host preferredEdge:NSMinYEdge];
    if (!popover.shown) [menu finish];
    return NULL;
}

void RegisterNavigationRailGlass(napi_env env, napi_value exports);
void RegisterCommandMenu(napi_env env, napi_value exports);

NAPI_MODULE_INIT() {
    napi_property_descriptor methods[] = {
        {"show", NULL, Show, NULL, NULL, NULL, napi_default, NULL},
        {"close", NULL, Close, NULL, NULL, NULL, napi_default, NULL}
    };
    napi_define_properties(env, exports, 2, methods);
    RegisterNavigationRailGlass(env, exports);
    RegisterCommandMenu(env, exports);
    return exports;
}
