import {
  type BackAccessory,
  backOptions,
  COLORS,
  EYES,
  FABRICS,
  FINE_TUNES,
  GLASSES,
  HATS,
  KINDS,
  makeBackPanel,
  MOUSTACHES,
  MOUTHS,
  NECKS,
  outlinePath,
  PINS,
  type PlushieLook,
  plushieOutline,
  type SpriteCell,
  spriteCell,
  spriteCrop,
  spriteDensity,
  spriteLayout,
  spriteUrl,
  toyStyles,
} from '@miauwatch/plushies';
import { ChoiceTileGroup, Slider, Switch } from '@shared/design-system';
import { useT } from '@shared/i18n';
import { useEffect, useRef } from 'react';

import { colorLabel, fineTuneLabel, optionLabel } from '../avatar/labels';
import * as styles from './lookControls.css';
import classic from './style-classic.webp';
import kitten from './style-kitten.webp';
import teddy from './style-teddy.webp';

import NoneIcon from '~icons/mdi/cancel';

/** The inside of a fabric swatch: a square share of its cell, away from the shaded edges. */
const FABRIC_CROP = { width: 0.45, height: 0.6 } as const;

/** The navigation id of one part control: `<prefix>:<part>`. */
const partNavId = (prefix: string | undefined, part: string) =>
  prefix === undefined ? undefined : `${prefix}:${part}`;

type PlushieKind = PlushieLook['kind'];

/** Each shape as a CSS mask image, made once, when first shown. */
const masks = new Map<PlushieKind, string>();
function shapeMask(kind: PlushieKind) {
  let mask = masks.get(kind);
  if (!mask) {
    const path = outlinePath(plushieOutline(kind));
    mask = `url("data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="${path}"/></svg>`
    )}")`;
    masks.set(kind, mask);
  }
  return mask;
}

interface PartProps {
  /** Prefix for the controls' navigation ids. See NavigableProps. */
  navId?: string;
}

export function ShapePicker({
  value,
  color,
  fabric,
  onChange,
  navId,
}: PartProps & {
  value: PlushieKind;
  color: string;
  fabric: PlushieLook['fabric'];
  onChange: (kind: PlushieKind) => void;
}) {
  const t = useT();
  const fabricCell = spriteCell('fabric', fabric);
  const fabricLayout = fabricCell && spriteCrop(fabricCell, FABRIC_CROP.width, FABRIC_CROP.height);
  return (
    <ChoiceTileGroup
      label={t('look.shape')}
      labelHidden
      navId={partNavId(navId, 'shape')}
      value={value}
      onChange={onChange}
      options={KINDS.map(kind => ({
        value: kind,
        label: optionLabel(kind),
        visual: (
          <span className={styles.shapeArea}>
            <span
              className={styles.shapeFill}
              style={{ WebkitMaskImage: shapeMask(kind), maskImage: shapeMask(kind) }}
            >
              {fabricCell && fabricLayout && (
                <img
                  className={styles.sheetImage}
                  src={fabricCell.sheet.url}
                  srcSet={fabricCell.sheet.srcSet}
                  alt=""
                  draggable={false}
                  decoding="async"
                  style={fabricLayout}
                />
              )}
              <span className={styles.fabricTint} style={{ backgroundColor: color }} />
              <span className={styles.volume} />
            </span>
          </span>
        ),
      }))}
    />
  );
}

export function ColorPicker({
  value,
  onChange,
  navId,
}: PartProps & { value: string; onChange: (color: string) => void }) {
  const t = useT();
  return (
    <ChoiceTileGroup
      label={t('look.color')}
      shape="swatch"
      navId={partNavId(navId, 'color')}
      value={value}
      onChange={onChange}
      options={COLORS.map(color => ({
        value: color.value,
        label: colorLabel(color.name),
        color: color.value,
      }))}
    />
  );
}

/** One option's picture from its sheet, or a "none" sign. */
function OptionPicture({ cell, tint }: { cell: SpriteCell | null; tint?: string }) {
  if (!cell) {
    return (
      <span className={styles.pictureArea}>
        <NoneIcon />
      </span>
    );
  }
  const image = spriteLayout(cell);
  const mask = `url(${spriteUrl(cell.sheet, spriteDensity())}) 0 0 / 100% 100% no-repeat`;
  return (
    <span className={styles.pictureArea}>
      <img
        className={styles.sheetImage}
        src={cell.sheet.url}
        srcSet={cell.sheet.srcSet}
        alt=""
        draggable={false}
        decoding="async"
        style={image}
      />
      {tint && (
        <span
          className={styles.tint}
          style={{ ...image, backgroundColor: tint, WebkitMask: mask, mask }}
        />
      )}
    </span>
  );
}

type PictureCategory = Parameters<typeof spriteCell>[0];

/** A choice among option values, shown as picture tiles. */
export function PicturePicker<T extends string>({
  label,
  category,
  values,
  value,
  tint,
  onChange,
  navId,
}: PartProps & {
  label: string;
  category: PictureCategory;
  values: readonly T[];
  value: T;
  /** Recolour the pictures (fabrics take the fur colour). */
  tint?: string;
  onChange: (value: T) => void;
}) {
  return (
    <ChoiceTileGroup
      label={label}
      navId={partNavId(navId, category)}
      value={value}
      onChange={onChange}
      options={values.map(option => ({
        value: option,
        label: optionLabel(option),
        visual: <OptionPicture cell={spriteCell(category, option)} tint={tint} />,
      }))}
    />
  );
}

export function FabricPicker({
  value,
  color,
  onChange,
  navId,
}: PartProps & {
  value: PlushieLook['fabric'];
  color: string;
  onChange: (fabric: PlushieLook['fabric']) => void;
}) {
  const t = useT();
  return (
    <PicturePicker
      label={t('look.fabric')}
      category="fabric"
      values={FABRICS}
      value={value}
      tint={color}
      onChange={onChange}
      navId={navId}
    />
  );
}

export function FineTuneControls({
  look,
  onChange,
  navId,
}: PartProps & { look: PlushieLook; onChange: (changes: Partial<PlushieLook>) => void }) {
  return (
    <div className={styles.controls}>
      {FINE_TUNES.map(tune => (
        <Slider
          key={tune.key}
          navId={partNavId(navId, tune.key)}
          label={fineTuneLabel(tune.key)}
          min={tune.min}
          max={tune.max}
          step={tune.step}
          value={look[tune.key] ?? tune.defaultValue}
          onChange={value => onChange({ [tune.key]: value })}
        />
      ))}
    </div>
  );
}

type LookProps = PartProps & {
  look: PlushieLook;
  onChange: (changes: Partial<PlushieLook>) => void;
};

// Same unadorned Plushie in each style, rendered once so hats and glasses never hide the differences.
const stylePictures = { classic, teddy, kitten };

export function StyleControls({ look, onChange, navId }: LookProps) {
  const t = useT();
  const style = look.style ?? 'classic';
  return (
    <>
      <ChoiceTileGroup
        label={t('look.style')}
        navId={partNavId(navId, 'style')}
        value={style}
        options={toyStyles.map(value => ({
          value,
          label: optionLabel(value),
          visual: (
            <img
              className={styles.tilePicture}
              src={stylePictures[value]}
              width={240}
              height={240}
              alt=""
              draggable={false}
            />
          ),
        }))}
        onChange={style => onChange({ style })}
      />
      {style !== 'classic' && (
        <Switch
          label={t('look.feet')}
          navId={partNavId(navId, 'feet')}
          checked={look.feet ?? true}
          onCheckedChange={feet => onChange({ feet })}
        />
      )}
    </>
  );
}

export function FaceControls({ look, onChange, navId }: LookProps) {
  const t = useT();
  return (
    <div className={styles.controls}>
      <PicturePicker
        label={t('look.eyes')}
        category="eyes"
        values={EYES}
        value={look.eyes}
        onChange={eyes => onChange({ eyes })}
        navId={navId}
      />
      <PicturePicker
        label={t('look.mouth')}
        category="mouth"
        values={MOUTHS}
        value={look.mouth}
        onChange={mouth => onChange({ mouth })}
        navId={navId}
      />
      <PicturePicker
        label={t('look.cheeks')}
        category="cheeks"
        values={['none', 'blush'] as const}
        value={look.cheeks ? 'blush' : 'none'}
        onChange={cheeks => onChange({ cheeks: cheeks === 'blush' })}
        navId={navId}
      />
      <PicturePicker
        label={t('look.moustache')}
        category="moustache"
        values={MOUSTACHES}
        value={look.moustache}
        onChange={moustache => onChange({ moustache })}
        navId={navId}
      />
    </div>
  );
}

function BackPicture({ back }: { back: Exclude<BackAccessory, 'none'> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (typeof Path2D === 'undefined') return;
    const context = ref.current?.getContext('2d');
    if (!context) return;
    const panel = makeBackPanel(back);
    context.clearRect(0, 0, 320, 240);
    if (back === 'cape') {
      context.drawImage(panel, 0, -2, 320, 213);
      return;
    }
    // Trim the hidden attachment edge and mirror the wing around the tile centre.
    context.save();
    for (const side of [1, -1]) {
      context.setTransform(side, 0, 0, 1, 160, 130);
      context.drawImage(panel, 54, 0, 170, 384, 0, -168, 149, 336);
    }
    context.restore();
  }, [back]);
  return <canvas ref={ref} width={320} height={240} className={styles.tilePicture} />;
}

export function AccessoryControls({ look, onChange, navId }: LookProps) {
  const t = useT();
  return (
    <div className={styles.controls}>
      <ChoiceTileGroup
        label={t('look.back')}
        wrapLabels
        navId={partNavId(navId, 'back')}
        value={look.back ?? 'none'}
        options={backOptions.map(value => ({
          value,
          label: optionLabel(value),
          visual: value === 'none' ? <OptionPicture cell={null} /> : <BackPicture back={value} />,
        }))}
        onChange={back => onChange({ back })}
      />
      <PicturePicker
        label={t('look.hat')}
        category="hat"
        values={HATS}
        value={look.hat}
        onChange={hat => onChange({ hat })}
        navId={navId}
      />
      <PicturePicker
        label={t('look.glasses')}
        category="glasses"
        values={GLASSES}
        value={look.glasses}
        onChange={glasses => onChange({ glasses })}
        navId={navId}
      />
      <PicturePicker
        label={t('look.pin')}
        category="pin"
        values={PINS}
        value={look.pin}
        onChange={pin => onChange({ pin })}
        navId={navId}
      />
      <PicturePicker
        label={t('look.neckwear')}
        category="neck"
        values={NECKS}
        value={look.neck}
        onChange={neck => onChange({ neck })}
        navId={navId}
      />
    </div>
  );
}
