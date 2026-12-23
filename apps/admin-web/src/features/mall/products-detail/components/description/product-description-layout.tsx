'use client';

import { useMemo } from 'react';
import {
  type DescriptionBlock,
  type ProductImageReference,
  toDescriptionBlocks,
} from '@packages/product-description';
import { parseProductDescription } from './parse-product-description';
import { ProductDescriptionImage } from './product-description-image';
import {
  ProductDescriptionInline,
  ProductDescriptionMarkdown,
} from './product-description-markdown';

const GALLERY_PHOTOS = 3;

export function ProductDescriptionLayout({ value }: { value: string }) {
  const blocks = useMemo(
    () => toDescriptionBlocks(value, parseProductDescription),
    [value]
  );

  if (blocks[0].kind === 'plain') {
    return <ProductDescriptionMarkdown value={value} />;
  }

  return (
    <div className="pd-layout">
      {blocks.map((block, index) => (
        <Block key={index} block={block} />
      ))}
    </div>
  );
}

function Block({ block }: { block: DescriptionBlock }) {
  switch (block.kind) {
    case 'hero':
      return (
        <header className="pd-hero">
          {block.image ? <Photos images={[block.image]} /> : null}
          <h1>
            <Title title={block.title} emphasis={block.emphasis} />
          </h1>
          {block.hook === null ? null : (
            <blockquote>
              <ProductDescriptionInline value={block.hook} />
            </blockquote>
          )}
        </header>
      );
    case 'section':
      return (
        <section>
          <Heading value={block.heading} />
          {block.markdown ? (
            <ProductDescriptionMarkdown value={block.markdown} part />
          ) : null}
        </section>
      );
    case 'points':
      return (
        <section>
          <Heading value={block.heading} />
          <ul role="list" className="pd-points">
            {block.items.map((item, index) => (
              <li key={index}>
                <span className="pd-point-title">
                  <ProductDescriptionInline value={item.title} />
                </span>
                {item.text ? (
                  <span className="pd-point-text">
                    <ProductDescriptionInline value={item.text} />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      );
    case 'feature':
      return (
        <section className="pd-feature">
          <h3>
            <Title title={block.title} emphasis={block.emphasis} />
          </h3>
          {block.body.map((markdown, index) => (
            <ProductDescriptionMarkdown key={index} value={markdown} part />
          ))}
          {block.evidence === null ? null : (
            <p className="pd-evidence">
              <ProductDescriptionInline value={block.evidence} />
            </p>
          )}
          <Photos images={block.images} />
        </section>
      );
    case 'steps':
      return (
        <section>
          <Heading value={block.heading} />
          <ol role="list" className="pd-steps">
            {block.steps.map((step, index) => (
              <li key={index}>
                <ProductDescriptionInline value={step} />
              </li>
            ))}
          </ol>
          <Photos images={block.images} />
        </section>
      );
    case 'gallery':
      return <Photos images={block.images} />;
    case 'folded':
      return (
        <details className="pd-fold">
          <summary>
            <h2>
              <ProductDescriptionInline value={block.heading} />
            </h2>
          </summary>
          {block.markdown ? (
            <ProductDescriptionMarkdown value={block.markdown} part />
          ) : null}
          {block.questions.map(({ question, answer }, index) => (
            <details key={index} className="pd-question">
              <summary>
                <span>
                  <ProductDescriptionInline value={question} />
                </span>
              </summary>
              <ProductDescriptionMarkdown value={answer} part />
            </details>
          ))}
        </details>
      );
    case 'plain':
      return <ProductDescriptionMarkdown value={block.markdown} part />;
  }
}

function Heading({ value }: { value: string }) {
  return (
    <h2 className="pd-heading">
      <ProductDescriptionInline value={value} />
    </h2>
  );
}

function Title({
  title,
  emphasis,
}: {
  title: string;
  emphasis: string | null;
}) {
  return (
    <>
      <ProductDescriptionInline value={title} />
      {emphasis === null ? null : (
        <>
          {' '}
          <strong className="pd-emphasis">
            <ProductDescriptionInline value={emphasis} />
          </strong>
        </>
      )}
    </>
  );
}

function Photos({ images }: { images: ProductImageReference[] }) {
  if (images.length === 0) {
    return null;
  }

  const gallery = images.length >= GALLERY_PHOTOS;

  return (
    <div className={gallery ? 'pd-photos pd-gallery' : 'pd-photos'}>
      {images.map((image, index) => (
        <figure key={index} className="pd-photo">
          <ProductDescriptionImage fileId={image.fileId} alt={image.alt} />
          {gallery && image.alt ? (
            <figcaption aria-hidden="true">{image.alt}</figcaption>
          ) : null}
        </figure>
      ))}
    </div>
  );
}
