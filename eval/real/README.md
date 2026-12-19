# Real photos for the detection benchmark

Put camera frames of real screens here, each with a sidecar JSON file of the
same name giving the true corners:

```
eval/real/macbook-left.jpg
eval/real/macbook-left.json
```

```json
{
  "corners": [
    [412.5, 233.0],
    [1490.0, 180.5],
    [1532.0, 905.0],
    [380.0, 860.5]
  ],
  "aspect": 1.6
}
```

- `corners`: pixel coordinates in the image, in the order top-left,
  top-right, bottom-right, bottom-left. For rounded screens, mark the
  virtual square corner where the straight edges would meet.
- `aspect` (optional): the screen's true width / height, e.g. 1.6 for a
  16:10 laptop.

PNG and JPEG are supported. `npm run eval` reports corner and aspect error
for every pair it finds.
