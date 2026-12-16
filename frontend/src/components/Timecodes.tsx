import { Fragment } from 'react';
import { timestamps } from '../lib/videoLinks';

const Timecodes = function ({
  text,
  seek,
  duration
}: {
  text: string;
  seek?: (time: number) => void;
  duration: number;
}) {
  if (!seek) return text;
  const matches = timestamps(text).filter(({ time }) => time < duration);
  let offset = 0;
  const parts = matches.map(({ label, time, index }) => {
    const prefix = text.slice(offset, index);
    offset = index + label.length;
    return (
      <Fragment key={index}>
        {prefix}
        <button className="timecode" onClick={() => seek(time)}>
          {label}
        </button>
      </Fragment>
    );
  });
  return (
    <>
      {parts}
      {text.slice(offset)}
    </>
  );
};

export { Timecodes };
