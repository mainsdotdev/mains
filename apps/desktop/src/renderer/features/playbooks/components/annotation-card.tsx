import { useLayoutEffect, useRef, useState, type Ref } from "react";
import { NodeResizer, NodeToolbar, Position, useViewportStore, type Node, type NodeProps } from "@xyflow/react";
import { PLAYBOOK_ANNOTATION_LENGTH, playbookAnnotationBounds, playbookAnnotationColors, playbookAnnotationSizes,
  type PlaybookNote } from "@mains/contracts/playbooks";
import { Button, DropdownMenu, DropdownMenuItem, Textarea } from "@/components/ui";
import { ArrowUp, Trash } from "@/components/ui/icons";
import { annotationTools } from "../lib/annotations";
import { CanvasLockButton, LockBadge, type LockAction } from "./canvas-lock";

type Kind = PlaybookNote["kind"];

export function AnnotationPreview({ kind, ref }: { kind: Kind; ref: Ref<HTMLDivElement> }) {
  const zoom = useViewportStore(state => state.transform[2]);
  const { width, height, color, offset, placeholder } = annotationTools[kind];
  return <div ref={ref} className="playbook-annotation-preview" aria-hidden>
    <div className="playbook-annotation" data-kind={kind} data-color={color}
      data-size="medium" style={{ width, height, transform: `scale(${zoom}) translate(-${offset.x}px,-${offset.y}px)` }}>
      {placeholder}
    </div>
  </div>;
}

type AnnotationData = LockAction & {
  item: PlaybookNote;
  editable: boolean;
  editing: boolean;
  onEdit(edit: boolean): void;
  onChange(item: PlaybookNote, group?: "measure"): void;
  onRemove(): void;
};

export type AnnotationNode = Node<AnnotationData, "annotation">;

function AnnotationTools({ item, onChange, onRemove, locked, onToggleLock }: AnnotationData) {
  const [menu, setMenu] = useState<{ type: "size" | "color"; rect: DOMRect }>();
  const [x, y, zoom] = useViewportStore(state => state.transform);
  const width = useViewportStore(state => state.width);
  const center = x + (item.x + item.width / 2) * zoom;
  const halfWidth = locked ? 24 : 150;
  const shift = Math.max(halfWidth - center, Math.min(0, width - halfWidth - center));
  const position = y + item.y * zoom < 130 ? Position.Bottom : Position.Top;
  const colorLabel = item.kind === "sticky" ? "Note color" : "Text color";
  const { label } = annotationTools[item.kind];
  const toggle = (type: "color" | "size", target: HTMLElement) =>
    setMenu(menu?.type === type ? undefined : { type, rect: target.getBoundingClientRect() });

  if (locked) return <NodeToolbar isVisible position={position} offset={10}>
    <div className="playbook-annotation-tools nodrag nopan">
      <CanvasLockButton name={label} locked onToggleLock={onToggleLock} />
    </div>
  </NodeToolbar>;
  return <NodeToolbar isVisible position={position} offset={14}>
    <div role="group" aria-label={`${label} formatting`} className="playbook-annotation-tools nodrag nopan nowheel"
      style={{ transform: `translateX(${shift}px)` }} onMouseDown={event => event.preventDefault()}>
      <Button tooltip={colorLabel} aria-label={colorLabel} aria-haspopup="menu" aria-expanded={menu?.type === "color"}
        onClick={event => toggle("color", event.currentTarget)}>
        <span className="playbook-swatch" data-color={item.color} data-kind={item.kind} />
        <ArrowUp className="size-3.5 rotate-180" aria-hidden />
      </Button>
      <span aria-hidden className="h-5 w-px bg-primary/15" />
      <Button tooltip="Text size" aria-label="Text size" aria-haspopup="menu" aria-expanded={menu?.type === "size"}
        className="w-20 justify-between text-s capitalize" onClick={event => toggle("size", event.currentTarget)}>
        {item.size}<ArrowUp className="size-3.5 rotate-180" aria-hidden />
      </Button>
      <Button aria-label="Bold" tooltip="Bold" aria-pressed={item.bold} className="font-bold"
        onClick={() => onChange({ ...item, bold: !item.bold })}>B</Button>
      <Button aria-label="Strikethrough" tooltip="Strikethrough" aria-pressed={item.strike}
        onClick={() => onChange({ ...item, strike: !item.strike })}><span className="line-through">S</span></Button>
      <span aria-hidden className="h-5 w-px bg-primary/15" />
      <CanvasLockButton name={label} locked={false} onToggleLock={onToggleLock} />
      <Button aria-label={`Delete ${label}`} tooltip="Delete" onClick={onRemove}><Trash className="size-4" aria-hidden /></Button>
    </div>
    {menu && <DropdownMenu isOpen aria-label={menu.type === "color" ? colorLabel : "Text size"}
      className="w-40" position={{ x: menu.rect.left, y: menu.rect.bottom + 8, anchorTop: menu.rect.top - 8 }}
      onClose={() => setMenu(undefined)}>
      {menu.type === "color" ? playbookAnnotationColors.map(color =>
        <DropdownMenuItem key={color} selected={item.color === color} className="capitalize"
          onClick={() => { onChange({ ...item, color }); setMenu(undefined); }}>
          <span className="playbook-swatch" data-color={color} data-kind={item.kind} />{color}
        </DropdownMenuItem>) : playbookAnnotationSizes.map(size =>
        <DropdownMenuItem key={size} selected={item.size === size} className="capitalize"
          onClick={() => { onChange({ ...item, size }); setMenu(undefined); }}>{size}</DropdownMenuItem>)}
    </DropdownMenu>}
  </NodeToolbar>;
}

export function AnnotationCard({ data, selected, dragging }: NodeProps<AnnotationNode>) {
  const { item, editable, editing, onEdit, onChange, locked } = data;
  const active = selected && editable && !locked;
  const { label, placeholder } = annotationTools[item.kind];
  const surface = useRef<HTMLDivElement>(null);
  // Wrapping can change after resizing or formatting, even without a keystroke.
  useLayoutEffect(() => {
    if (!active || item.kind !== "text" || item.height >= playbookAnnotationBounds.maxHeight) return;
    const field = surface.current?.firstElementChild;
    if (!field || field.scrollHeight <= field.clientHeight) return;
    const height = Math.min(playbookAnnotationBounds.maxHeight, item.height + field.scrollHeight - field.clientHeight);
    onChange({ ...item, height }, "measure");
  }, [active, item, onChange]);
  return <>
    {active && <NodeResizer {...playbookAnnotationBounds[item.kind]} maxWidth={playbookAnnotationBounds.maxWidth}
      maxHeight={playbookAnnotationBounds.maxHeight} />}
    {locked && <LockBadge className="absolute -top-5 right-0" />}
    {selected && editable && !dragging && <AnnotationTools {...data} />}
    <div ref={surface} className="playbook-annotation" data-color={item.color} data-kind={item.kind} data-size={item.size}
      data-bold={item.bold} data-strike={item.strike} onDoubleClick={event => {
        event.stopPropagation();
        if (editable && !locked) onEdit(true);
      }}>
      {editing && active ? <Textarea variant="bare" autoFocus className="nodrag nopan nowheel noscrollbar"
        aria-label={label} placeholder={placeholder} maxLength={PLAYBOOK_ANNOTATION_LENGTH} value={item.text}
        onChange={event => onChange({ ...item, text: event.currentTarget.value })}
        onBlur={() => onEdit(false)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
            event.preventDefault();
            event.stopPropagation();
            const node = event.currentTarget.closest<HTMLElement>(".react-flow__node");
            onEdit(false);
            node?.focus({ preventScroll: true });
          }
        }} /> :
        <div className="size-full overflow-y-auto whitespace-pre-wrap wrap-anywhere noscrollbar nowheel">
          {item.text || <span className="opacity-50">{placeholder}</span>}
        </div>}
    </div>
  </>;
}
